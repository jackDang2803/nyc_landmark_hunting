import { matchScore, outlineDataUrl } from "./score.js";

const $ = (s) => document.querySelector(s);
const CALIBRATE = new URLSearchParams(location.search).has("calibrate");
const NYC = [40.735, -73.96];

const state = {
  mode: "street",           // "street" | "camera"
  landmarks: [],
  challenges: new Map(),    // id -> ground-truth pose
  current: null,
  you: null,                // {lat,lng} from GPS
  pose: null,               // street view pose {lat,lng,heading,pitch,zoom}
  lastShot: null,
};

// ---------- geo helpers ----------
const R = 6371000, rad = (d) => d * Math.PI / 180, deg = (r) => r * 180 / Math.PI;
function dist(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function bearing(a, b) {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}
function move(p, brg, m) {
  const d = m / R, t = rad(brg), la = rad(p.lat), lo = rad(p.lng);
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(t));
  const lo2 = lo + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return { lat: deg(la2), lng: deg(lo2) };
}
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const fmtDist = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);

// LPC images don't send CORS headers; route through a CORS-enabled resizing proxy so we can read pixels.
const photoUrl = (l, w = 900) => `https://images.weserv.nl/?url=${encodeURIComponent(l.image.replace(/^https?:\/\//, ""))}&w=${w}`;
const svUrl = (p) => `https://www.google.com/maps/embed?pb=!6m7!1m6!2m2!1d${p.lat.toFixed(6)}!2d${p.lng.toFixed(6)}!3f${p.heading.toFixed(1)}!4f${p.pitch.toFixed(1)}!5f${p.zoom.toFixed(2)}`;

function loadImg(img, src) {
  return new Promise((res, rej) => {
    img.crossOrigin = "anonymous";
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = src;
  });
}

function show(id) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === id));
  if (id === "home") setTimeout(() => map.invalidateSize(), 0);
  if (id === "sv") setTimeout(() => svMap.invalidateSize(), 0);
  if (id !== "cam") stopCamera();
}

// ---------- storage (best scores, per device) ----------
function getBest() { try { return JSON.parse(localStorage.getItem("lh-best") || "{}"); } catch { return {}; } }
function setBest(id, s) { try { const b = getBest(); if (!(b[id] >= s)) { b[id] = s; localStorage.setItem("lh-best", JSON.stringify(b)); } } catch {} }

// ---------- home map ----------
const map = L.map("map", { preferCanvas: true, zoomControl: false }).setView(NYC, 12);
L.control.zoom({ position: "topright" }).addTo(map);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: '&copy; OpenStreetMap contributors', maxZoom: 19,
}).addTo(map);
const markerLayer = L.layerGroup().addTo(map);
let youMarker = null;

function renderMarkers() {
  markerLayer.clearLayers();
  const best = getBest();
  // Every landmark is playable in both modes; scored Street View challenges are drawn last so they sit on top.
  const isCh = (l) => state.mode === "street" && state.challenges.has(l.id);
  const ordered = [...state.landmarks].sort((a, b) => isCh(a) - isCh(b));
  for (const l of ordered) {
    const ch = isCh(l);
    const m = L.circleMarker([l.lat, l.lng], {
      radius: ch ? 9 : 5,
      color: "#16140f", weight: ch ? 2.5 : 1,
      fillColor: best[l.id] != null ? "#3c8d5a" : ch ? "#f5c400" : "#a8432a",
      fillOpacity: ch ? 1 : 0.75,
    }).addTo(markerLayer);
    m.bindTooltip(ch ? `★ ${l.name}` : l.name, { direction: "top" });
    m.on("click", () => openSheet(l));
  }
  const n = state.landmarks.length;
  $("#hint").textContent = state.mode === "street"
    ? `${n} landmarks · gold ★ = scored`
    : `${n} landmarks — go to one and match the photo`;
}

// ---------- search ----------
const searchLabel = (l) => `${l.name} — ${l.address}, ${l.boro}`;
function findLandmark(q) {
  q = q.trim().toLowerCase();
  if (!q) return null;
  return state.landmarks.find((l) => searchLabel(l).toLowerCase() === q)
    || state.landmarks.find((l) => l.name.toLowerCase().startsWith(q))
    || state.landmarks.find((l) => searchLabel(l).toLowerCase().includes(q));
}
function goTo(l) {
  map.setView([l.lat, l.lng], 17);
  openSheet(l);
  $("#search").blur();
}
$("#search").addEventListener("change", (e) => { const l = findLandmark(e.target.value); if (l) goTo(l); });
$("#search").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const l = findLandmark(e.target.value);
  if (l) goTo(l);
});

function openSheet(l) {
  clearRoute();
  state.current = l;
  $("#sheetImg").src = photoUrl(l, 600);
  $("#sheetLp").textContent = l.id;
  $("#sheetName").textContent = l.name;
  $("#sheetMeta").textContent = [l.date, l.architect, l.hood && `${l.hood}, ${l.boro}`].filter(Boolean).join(" · ");
  $("#sheetDist").textContent = state.you ? `${fmtDist(dist(state.you, l))} from you` : "";
  $("#reportLink").href = l.report;
  const best = getBest()[l.id];
  const label = state.mode === "camera" ? "Open camera"
    : state.challenges.has(l.id) ? "Find the spot ★" : "Explore (free play)";
  $("#playBtn").textContent = label + (best != null ? ` (best ${best})` : "");
  $("#sheet").classList.remove("hidden");
}
$(".sheet-close").onclick = () => { $("#sheet").classList.add("hidden"); clearRoute(); };
$("#playBtn").onclick = () => (state.mode === "street" ? startStreet(state.current) : startCamera(state.current));

document.querySelectorAll(".mode").forEach((b) => (b.onclick = () => {
  state.mode = b.dataset.mode;
  document.querySelectorAll(".mode").forEach((x) => x.classList.toggle("active", x === b));
  $("#nearMe").classList.toggle("hidden", state.mode !== "camera");
  $("#sheet").classList.add("hidden");
  clearRoute();
  if (state.mode === "camera") locate();
  renderMarkers();
}));

function locate() {
  return new Promise((res) => {
    if (!navigator.geolocation) return res(state.you);
    navigator.geolocation.getCurrentPosition((p) => {
      state.you = { lat: p.coords.latitude, lng: p.coords.longitude };
      if (!youMarker) youMarker = L.marker(state.you, { icon: L.divIcon({ className: "", html: '<div class="you-dot"></div>', iconSize: [16, 16] }) }).addTo(map);
      youMarker.setLatLng(state.you);
      res(state.you);
    }, () => res(state.you), { enableHighAccuracy: true, timeout: 10000 });
  });
}
$("#nearMe").onclick = async () => {
  const btn = $("#nearMe");
  btn.disabled = true;
  await locate();
  btn.disabled = false;
  if (!state.you) return alert("Couldn't get your location. Allow location access and try again.");
  const near = [...state.landmarks].sort((a, b) => dist(state.you, a) - dist(state.you, b))[0];
  if (!near) return;
  openSheet(near);
  showRoute(state.you, near);
};

// ---------- walking directions (keyless: FOSSGIS OSRM foot profile on OSM data) ----------
const routeLine = L.polyline([], { color: "#a8432a", weight: 5, opacity: 0.9, dashArray: "1 9", lineCap: "round" });
let routeReq = 0;
function clearRoute() {
  routeReq++;
  routeLine.remove();
  $("#route").classList.add("hidden");
}
const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
function stepText(s, l) {
  const m = s.maneuver, on = s.name ? ` onto ${s.name}` : "";
  if (m.type === "depart") return `Head ${COMPASS[Math.round(m.bearing_after / 45) % 8]}${s.name ? ` on ${s.name}` : ""}`;
  if (m.type === "arrive") return `Arrive at ${l.name}`;
  const mod = m.modifier || "";
  if (!mod || mod === "straight") return `Continue${on}`;
  if (mod === "uturn") return `Turn around${on}`;
  return `${mod.startsWith("slight") ? "Bear" : "Turn"} ${mod.replace(/^(slight|sharp) /, "")}${on}`;
}
async function showRoute(from, l) {
  clearRoute();
  const id = ++routeReq;
  $("#routeSum").textContent = "Finding a walking route…";
  $("#routeSteps").innerHTML = "";
  $("#routeGmaps").href = `https://www.google.com/maps/dir/?api=1&origin=${from.lat},${from.lng}&destination=${l.lat},${l.lng}&travelmode=walking`;
  $("#route").classList.remove("hidden");
  try {
    const r = await fetch(`https://routing.openstreetmap.de/routed-foot/route/v1/foot/${from.lng},${from.lat};${l.lng},${l.lat}?overview=full&geometries=geojson&steps=true`);
    const rt = (await r.json()).routes?.[0];
    if (id !== routeReq) return; // a newer request or close happened meanwhile
    if (!rt) throw new Error("no route");
    routeLine.setLatLngs(rt.geometry.coordinates.map(([x, y]) => [y, x])).addTo(map);
    const wide = innerWidth > 760, sheetH = $("#sheet").offsetHeight;
    map.fitBounds(routeLine.getBounds(), wide
      ? { paddingTopLeft: [420, 60], paddingBottomRight: [60, 60], maxZoom: 18 }
      : { paddingTopLeft: [30, 60], paddingBottomRight: [30, Math.min(sheetH + 40, innerHeight * 0.6)], maxZoom: 18 });
    $("#routeSum").textContent = `🚶 ${Math.max(1, Math.round(rt.duration / 60))} min · ${fmtDist(rt.distance)}`;
    const steps = rt.legs[0].steps.filter((s) => s.distance > 0 || s.maneuver.type === "arrive");
    $("#routeSteps").innerHTML = "";
    for (const s of steps) {
      const li = document.createElement("li");
      li.textContent = stepText(s, l) + " ";
      if (s.distance > 0) { const d = document.createElement("span"); d.textContent = fmtDist(s.distance); li.append(d); }
      $("#routeSteps").append(li);
    }
  } catch {
    if (id !== routeReq) return;
    $("#routeSum").textContent = "Route unavailable — try Maps";
    map.setView(state.you, 16);
  }
}

// ---------- Street View mode ----------
const svMap = L.map("svMap", { zoomControl: false, attributionControl: false }).setView(NYC, 17);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 21, maxNativeZoom: 19 }).addTo(svMap);
const lmMarker = L.circleMarker(NYC, { radius: 10, color: "#16140f", weight: 2, fillColor: "#a8432a", fillOpacity: 1 }).addTo(svMap);
const camMarker = L.marker(NYC, { draggable: true, icon: L.divIcon({ className: "", html: '<div class="cam-dot"></div>', iconSize: [22, 22] }) });
const cone = L.polygon([], { color: "#16140f", weight: 1, fillColor: "#f5c400", fillOpacity: 0.35 });
let svTimer = null;

const fovOf = (zoom) => 180 / Math.pow(2, zoom); // approx. horizontal FOV for a Street View zoom level

async function startStreet(l) {
  state.current = l;
  state.pose = null;
  $("#svLp").textContent = l.id;
  $("#svName").textContent = l.name;
  $("#svPlaceholder").classList.remove("hidden");
  $("#svFrame").removeAttribute("src");
  camMarker.remove(); cone.remove();
  lmMarker.setLatLng([l.lat, l.lng]);
  show("sv");
  svMap.setView([l.lat, l.lng], 18);
  const ghost = $("#svGhost");
  ghost.style.opacity = $("#svOpacity").value / 100;
  try {
    await loadImg(ghost, photoUrl(l));
    $("#svStage").style.aspectRatio = `${ghost.naturalWidth} / ${ghost.naturalHeight}`;
  } catch { ghost.removeAttribute("src"); }
  fitStage();
}
function fitStage() {
  // keep the stage inside its container while preserving the photo aspect ratio
  const wrap = $("#svStage").parentElement, ghost = $("#svGhost");
  if (!ghost.naturalWidth) return;
  const ar = ghost.naturalWidth / ghost.naturalHeight;
  const maxW = wrap.clientWidth - 24, maxH = wrap.clientHeight - 60;
  const w = Math.min(maxW, maxH * ar);
  $("#svStage").style.width = `${w}px`;
}
window.addEventListener("resize", fitStage);

svMap.on("click", (e) => {
  if (!state.current) return;
  const p = { lat: e.latlng.lat, lng: e.latlng.lng };
  const keep = state.pose || { pitch: 10, zoom: 0.8 };
  state.pose = { ...p, heading: bearing(p, state.current), pitch: keep.pitch, zoom: keep.zoom };
  updatePose(true);
});
camMarker.on("drag", (e) => {
  const ll = e.target.getLatLng();
  state.pose.lat = ll.lat; state.pose.lng = ll.lng;
  updatePose(false);
});

function updatePose(immediate) {
  const p = state.pose;
  if (!p) return;
  $("#svPlaceholder").classList.add("hidden");
  camMarker.setLatLng([p.lat, p.lng]).addTo(svMap);
  svMap.panInside([p.lat, p.lng], { padding: [40, 40] });
  const half = fovOf(p.zoom) / 2, len = 70;
  cone.setLatLngs([[p.lat, p.lng], move(p, p.heading - half, len), move(p, p.heading + half, len)]).addTo(svMap);
  $("#svReadout").textContent = `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)} · hdg ${p.heading.toFixed(0)}° · pitch ${p.pitch.toFixed(0)}° · zoom ${p.zoom.toFixed(2)}`;
  clearTimeout(svTimer);
  svTimer = setTimeout(() => { $("#svFrame").src = svUrl(p); }, immediate ? 0 : 350);
}

const ACTIONS = {
  rotL: (p) => (p.heading = (p.heading - 4 + 360) % 360),
  rotR: (p) => (p.heading = (p.heading + 4) % 360),
  fwd: (p) => Object.assign(p, move(p, p.heading, 8)),
  back: (p) => Object.assign(p, move(p, p.heading + 180, 8)),
  left: (p) => Object.assign(p, move(p, p.heading - 90, 8)),
  right: (p) => Object.assign(p, move(p, p.heading + 90, 8)),
  up: (p) => (p.pitch = Math.min(80, p.pitch + 4)),
  down: (p) => (p.pitch = Math.max(-40, p.pitch - 4)),
  zin: (p) => (p.zoom = Math.min(3, p.zoom + 0.2)),
  zout: (p) => (p.zoom = Math.max(0, p.zoom - 0.2)),
  aim: (p) => (p.heading = bearing(p, state.current)),
};
function act(name) {
  if (!state.pose) return;
  ACTIONS[name](state.pose);
  updatePose(false);
}
document.querySelectorAll(".pad-grid button").forEach((b) => (b.onclick = () => act(b.dataset.act)));
const KEYS = { ArrowLeft: "rotL", ArrowRight: "rotR", ArrowUp: "fwd", ArrowDown: "back", w: "fwd", s: "back", a: "left", d: "right", r: "up", f: "down", "+": "zin", "=": "zin", "-": "zout", t: "aim", q: "rotL", e: "rotR" };
window.addEventListener("keydown", (e) => {
  if (!$("#sv").classList.contains("active") || !KEYS[e.key]) return;
  e.preventDefault();
  act(KEYS[e.key]);
});

$("#svOpacity").oninput = (e) => ($("#svGhost").style.opacity = e.target.value / 100);
const peek = (on) => ($("#svGhost").style.opacity = on ? 1 : $("#svOpacity").value / 100);
$("#svFlip").onpointerdown = () => peek(true);
$("#svFlip").onpointerup = $("#svFlip").onpointerleave = () => peek(false);

if (CALIBRATE) $("#svCopy").classList.remove("hidden");
$("#svCopy").onclick = async () => {
  const p = state.pose; if (!p) return;
  const rec = { id: state.current.id, name: state.current.name, lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6), heading: +p.heading.toFixed(1), pitch: +p.pitch.toFixed(1), zoom: +p.zoom.toFixed(2) };
  const txt = JSON.stringify(rec);
  console.log(txt);
  try { await navigator.clipboard.writeText(txt + ","); $("#svCopy").textContent = "Copied!"; } catch { prompt("Pose JSON", txt); }
  setTimeout(() => ($("#svCopy").textContent = "Copy pose (calibrate)"), 1200);
};

$("#svLock").onclick = () => {
  const p = state.pose, l = state.current;
  if (!p) { $("#svPlaceholder").textContent = "First tap the map to stand somewhere!"; return; }
  const truth = state.challenges.get(l.id);
  if (!truth) {
    showResult({ score: null, detail: "Free play: nobody has calibrated the photographer's spot here yet, so there's no score. Compare the two views yourself!", svPose: p });
    return;
  }
  const d = dist(p, truth), dh = angDiff(p.heading, truth.heading), dp = Math.abs(p.pitch - truth.pitch), dz = Math.abs(p.zoom - truth.zoom);
  const s = Math.round(100 * Math.exp(-((d / 45) ** 2)) * Math.exp(-((dh / 22) ** 2)) * Math.exp(-((dp / 25) ** 2)) * Math.exp(-((dz / 1.4) ** 2)));
  showResult({
    score: s,
    detail: `Photographer stood ${fmtDist(d)} from you · aim off by ${dh.toFixed(0)}° · tilt off by ${dp.toFixed(0)}°`,
    svPose: p,
  });
};

// ---------- Camera (on-site) mode ----------
let stream = null;
async function startCamera(l) {
  state.current = l;
  $("#camLp").textContent = l.id;
  $("#camName").textContent = l.name;
  show("cam");
  const ghost = $("#camGhost"), msg = $("#camMsg");
  ghost.classList.remove("edges");
  ghost.style.opacity = $("#camOpacity").value / 100;
  ghost.dataset.outline = "";
  msg.classList.add("hidden");
  try {
    await loadImg(ghost, photoUrl(l));
    ghost.dataset.photo = ghost.src;
    sizeCamStage();
  } catch { msg.textContent = "Couldn't load the archive photo."; msg.classList.remove("hidden"); }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } }, audio: false });
    $("#video").srcObject = stream;
    await $("#video").play().catch(() => {});
  } catch (err) {
    msg.textContent = "Camera unavailable — allow camera access (needs https).";
    msg.classList.remove("hidden");
  }
  if (state.you && dist(state.you, l) > 400) {
    msg.textContent = `You're ${fmtDist(dist(state.you, l))} away. Head over — or practice by aiming at a screen.`;
    msg.classList.remove("hidden");
    setTimeout(() => msg.classList.add("hidden"), 3500);
  }
}
function sizeCamStage() {
  const ghost = $("#camGhost");
  if (!ghost.naturalWidth) return;
  const ar = ghost.naturalWidth / ghost.naturalHeight;
  const lay = document.querySelector(".cam-layout");
  const maxW = lay.clientWidth - 20, maxH = lay.clientHeight - 130;
  const w = Math.min(maxW, maxH * ar);
  Object.assign($("#camStage").style, { width: `${w}px`, height: `${w / ar}px`, aspectRatio: "auto" });
}
window.addEventListener("resize", sizeCamStage);
function stopCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
}
$("#camOpacity").oninput = (e) => ($("#camGhost").style.opacity = e.target.value / 100);
$("#camEdges").onclick = () => {
  const g = $("#camGhost");
  if (!g.dataset.outline) {
    try { g.dataset.outline = outlineDataUrl(g); } catch { return; }
  }
  const on = g.src !== g.dataset.outline;
  g.crossOrigin = "anonymous";
  g.src = on ? g.dataset.outline : g.dataset.photo;
  g.style.opacity = on ? 1 : $("#camOpacity").value / 100;
  $("#camEdges").textContent = on ? "Photo" : "Outline";
};

$("#snap").onclick = async () => {
  const v = $("#video");
  if (!v.videoWidth) return;
  const archive = new Image();
  await loadImg(archive, photoUrl(state.current));
  // crop the video like object-fit: cover into the archive photo's aspect ratio
  const ar = archive.naturalWidth / archive.naturalHeight, var_ = v.videoWidth / v.videoHeight;
  let sw = v.videoWidth, sh = v.videoHeight;
  if (var_ > ar) sw = sh * ar; else sh = sw / ar;
  const sx = (v.videoWidth - sw) / 2, sy = (v.videoHeight - sh) / 2;
  const c = $("#work");
  c.width = 900; c.height = Math.round(900 / ar);
  c.getContext("2d").drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const { score, r } = matchScore(archive, { src: c, sx: 0, sy: 0, sw: c.width, sh: c.height });
  showResult({ score, detail: `Edge match r = ${r.toFixed(2)}`, shot: c.toDataURL("image/jpeg", 0.85) });
};

// ---------- result ----------
const RANKS = [[90, "Time Machine"], [75, "Doppelgänger"], [55, "Close Encounter"], [35, "Right Block"], [15, "Tourist"], [0, "Wrong Borough"]];
function showResult({ score, detail, shot, svPose }) {
  const l = state.current;
  $("#scoreNum").textContent = score == null ? "–" : score;
  $("#rank").textContent = score == null ? "Free play" : RANKS.find(([t]) => score >= t)[1];
  $("#scoreDetail").textContent = detail;
  $("#resArchive").src = photoUrl(l);
  const mine = $("#resMine"), svBox = $("#resMineSv");
  if (svPose) {
    mine.classList.add("hidden"); svBox.classList.remove("hidden");
    svBox.innerHTML = `<iframe src="${svUrl(svPose)}" title="Your view"></iframe>`;
  } else {
    svBox.classList.add("hidden"); svBox.innerHTML = ""; mine.classList.remove("hidden");
    mine.src = shot;
  }
  $("#fact").innerHTML = `<b>${l.name}</b> (${l.id}) — ${l.address}, ${l.hood || ""} ${l.boro}.<br>
    Built ${l.date || "n/a"}${l.architect ? ` by ${l.architect}` : ""}${l.style ? ` · ${l.style}` : ""}.<br>
    <a href="${l.report}" target="_blank" rel="noopener">Read the LPC designation report →</a>`;
  if (score != null) setBest(l.id, score);
  const b = getBest()[l.id];
  $("#best").textContent = b != null ? `Your best here: ${b}` : "";
  state.lastShot = { svPose };
  show("result");
}
$("#retry").onclick = () => {
  if (state.lastShot?.svPose) { show("sv"); updatePose(true); }
  else startCamera(state.current);
};
$("#newLandmark").onclick = () => { show("home"); renderMarkers(); };
document.querySelectorAll(".back").forEach((b) => (b.onclick = () => { show("home"); renderMarkers(); }));

// ---------- boot ----------
const [lms, chs] = await Promise.all([
  fetch("data/landmarks.json").then((r) => r.json()),
  fetch("data/challenges.json").then((r) => r.json()).catch(() => []),
]);
state.landmarks = lms;
for (const c of chs) state.challenges.set(c.id, c);
const dl = $("#lmList");
for (const l of lms) dl.append(new Option(searchLabel(l), searchLabel(l)));
renderMarkers();
window.__game = { state, startStreet, startCamera, showResult, updatePose, move, bearing }; // debug hook
