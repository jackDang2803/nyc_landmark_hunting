// Perspective-match scoring: compare edge structure of two images.
// Both images are resampled to the same small grid, converted to Sobel edge
// magnitude, z-normalised, then correlated over a few pixel shifts (tolerates
// small misalignment). Pearson r of edge maps ~0.05 for unrelated scenes and
// ~0.4+ for a well-matched viewpoint.

const GRID_W = 96;
const MAX_SHIFT = 4;

function edgeMap(src, sx, sy, sw, sh, w, h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  // 3x3 box blur to suppress texture noise
  const b = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let s = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += g[(y + dy) * w + x + dx];
    b[y * w + x] = s / 9;
  }
  const e = new Float32Array(w * h);
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x;
    const gx = b[i - w + 1] + 2 * b[i + 1] + b[i + w + 1] - b[i - w - 1] - 2 * b[i - 1] - b[i + w - 1];
    const gy = b[i + w - 1] + 2 * b[i + w] + b[i + w + 1] - b[i - w - 1] - 2 * b[i - w] - b[i - w + 1];
    e[i] = Math.hypot(gx, gy);
  }
  // rank-free normalisation: z-score
  let m = 0; for (const v of e) m += v; m /= e.length;
  let sd = 0; for (const v of e) sd += (v - m) ** 2; sd = Math.sqrt(sd / e.length) || 1;
  for (let i = 0; i < e.length; i++) e[i] = (e[i] - m) / sd;
  return e;
}

function bestCorrelation(a, b, w, h) {
  let best = -1;
  for (let dy = -MAX_SHIFT; dy <= MAX_SHIFT; dy++) for (let dx = -MAX_SHIFT; dx <= MAX_SHIFT; dx++) {
    let sab = 0, saa = 0, sbb = 0, sa = 0, sb = 0, n = 0;
    for (let y = Math.max(0, dy); y < Math.min(h, h + dy); y++) {
      for (let x = Math.max(0, dx); x < Math.min(w, w + dx); x++) {
        const va = a[y * w + x], vb = b[(y - dy) * w + (x - dx)];
        sab += va * vb; saa += va * va; sbb += vb * vb; sa += va; sb += vb; n++;
      }
    }
    const cov = sab / n - (sa / n) * (sb / n);
    const r = cov / Math.sqrt((saa / n - (sa / n) ** 2) * (sbb / n - (sb / n) ** 2) || 1);
    if (r > best) best = r;
  }
  return best;
}

/** Score how well `shot` (a crop of a video/canvas) matches `archive` (an <img>). */
export function matchScore(archive, shot) {
  const aspect = archive.naturalWidth / archive.naturalHeight;
  const w = GRID_W, h = Math.round(GRID_W / aspect);
  const a = edgeMap(archive, 0, 0, archive.naturalWidth, archive.naturalHeight, w, h);
  const b = edgeMap(shot.src, shot.sx, shot.sy, shot.sw, shot.sh, w, h);
  const r = bestCorrelation(a, b, w, h);
  const t = Math.min(1, Math.max(0, (r - 0.06) / 0.4));
  return { r, score: Math.round(100 * Math.pow(t, 0.8)) };
}

/** White-on-transparent outline of an image, for the "Outline" ghost mode. */
export function outlineDataUrl(img, width = 640) {
  const h = Math.round(width * img.naturalHeight / img.naturalWidth);
  const e = edgeMap(img, 0, 0, img.naturalWidth, img.naturalHeight, width, h);
  const c = document.createElement("canvas");
  c.width = width; c.height = h;
  const ctx = c.getContext("2d");
  const out = ctx.createImageData(width, h);
  for (let i = 0; i < e.length; i++) {
    const a = Math.max(0, Math.min(255, (e[i] - 0.8) * 140));
    out.data[i * 4] = 255; out.data[i * 4 + 1] = 230; out.data[i * 4 + 2] = 80; out.data[i * 4 + 3] = a;
  }
  ctx.putImageData(out, 0, 0);
  return c.toDataURL();
}
