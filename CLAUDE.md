# Landmark Hunting NYC

Game Night entry for AI Dev 26 x NYC (NYC track). The player picks an NYC landmark and recreates its official LPC designation photo by matching the photographer's **viewpoint** (where they stood, which way they faced, the tilt and the zoom).

- Live: https://jackdang2803.github.io/nyc_landmark_hunting/ (GitHub Pages serves `main`/root; every push redeploys in about a minute)
- Demo deadline: coding stops at 7:00 pm. Prefer a small change that works over a big one that doesn't.

## Stack

Static site with no build step: plain ES modules, plus Leaflet loaded from cdnjs. Serve it locally with `python -m http.server 8765` from the repo root. Opening the file directly doesn't work because the modules and `fetch` need http.

| File | Role |
|---|---|
| `index.html` | All four screens: `#home` (map), `#sv` (Street View hunt), `#cam` (on-site camera hunt), `#result` |
| `app.js` | Game state, maps, Street View pose controls, camera capture, result screen |
| `score.js` | Camera-mode scoring: Sobel edge maps correlated over ±4 px shifts |
| `data/landmarks.json` | 1,475 LPC individual landmarks. Regenerate with `node scripts/fetch_landmarks.mjs` |
| `data/challenges.json` | The correct camera pose for each Street View challenge |

## Gotchas (each one already cost time)

- **Keep the game keyless.** The event rules ban API keys in the game, so every external service is one that needs no key:
  - Street View is an iframe of `https://www.google.com/maps/embed?pb=!6m7!1m6!2m2!1d{lat}!2d{lng}!3f{heading}!4f{pitch}!5f{zoom}`. Pitch is positive when looking up. Zoom is about 0.8 by default.
  - The basemap is OSM tiles. CARTO tiles now return an "API key required" watermark.
- **The iframe is cross-origin.** We can't read its pixels or its current view, so Street View scoring compares the player's pose with `challenges.json` (`svLock.onclick` in `app.js`). Pixel scoring only works in camera mode. The iframe has `pointer-events: none`, and our own controls own the view.
- **LPC photos have no CORS headers.** Load them through `photoUrl()`, which goes via `images.weserv.nl`. Pixel reads on the canvas fail with a raw `nyc.gov` URL.
- **The Street View embed snaps to the nearest panorama,** which is sometimes a user-uploaded photosphere ("Untitled" in its corner). Nudge the pose until the label shows a street name.
- **The phone camera needs HTTPS.** Test it on the Pages URL. A LAN IP won't work.
- **Debug hook:** `window.__game` exposes `state`, `startStreet`, `startCamera`, `showResult`, `updatePose`, `move` and `bearing`, so you can drive the game from Playwright or the console.

## Adding a Street View challenge

1. Open `/?calibrate`. Street View mode now shows every landmark, plus a **Copy pose** button.
2. Pick a landmark, tap the map near where the photographer stood, then step, turn, tilt and zoom until the see-through photo lines up with Street View.
3. Press **Copy pose** and append the JSON to `data/challenges.json`. Each challenge's `id` must match an `id` in `landmarks.json` (for example `LP-1295`).

Pick landmarks whose LPC photo is a street-level exterior shot with a clear corner or skyline. Skip interiors, aerials and close-up details.

## Tuning

- Street View score: the Gaussian falloffs in `svLock.onclick`. Distance 45 m, heading 22°, pitch 25°, zoom 1.4.
- Camera score: `(r - 0.06) / 0.4` in `matchScore` (`score.js`). Calibrate it from real phone shots. Unrelated scenes give r of about 0.05, a good match about 0.4 or higher.
- Rank names: `RANKS` in `app.js`.

## Event rules that apply to code

Credit the sources: LPC data and photos, Google Street View and OSM. The footer and the README carry these credits. Keep secrets, private files and personal information out of the repo, which is public.
