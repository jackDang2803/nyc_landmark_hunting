// Pulls NYC LPC individual landmarks (public ArcGIS feature service) into data/landmarks.json
// Usage: node scripts/fetch_landmarks.mjs
import { writeFileSync } from "node:fs";
const URL_BASE = "https://services5.arcgis.com/Oos4pNA2538iVFA1/arcgis/rest/services/Ind_Landmark_Lots_POLY/FeatureServer/0/query";
const FIELDS = "LPC_NAME,LP_NumTrim,Address,BORO,NEIGHBORHO,Date_Comb,Arch_Prima,Style_Prim,URL_REPORT,URL_IMAGE,LPC_SiteSt";
const byLp = new Map();
for (let offset = 0; ; offset += 1000) {
  const q = new URLSearchParams({ where: "1=1", outFields: FIELDS, outSR: "4326", returnCentroid: "true", returnGeometry: "false", resultOffset: offset, resultRecordCount: 1000, f: "json" });
  const j = await (await fetch(`${URL_BASE}?${q}`)).json();
  for (const f of j.features ?? []) {
    const a = f.attributes, c = f.centroid;
    if (!c || !a.LP_NumTrim || !a.URL_IMAGE) continue;
    const id = a.LP_NumTrim.trim();
    if (byLp.has(id)) continue;
    byLp.set(id, {
      id, name: a.LPC_NAME?.trim(), address: a.Address?.trim(), boro: a.BORO, hood: a.NEIGHBORHO?.trim(),
      date: a.Date_Comb?.trim(), architect: a.Arch_Prima?.trim(), style: a.Style_Prim?.trim(),
      report: a.URL_REPORT?.replace(/^http:/, "https:"), image: a.URL_IMAGE.replace(/^http:\/\/www1\./, "https://www."),
      lat: +c.y.toFixed(6), lng: +c.x.toFixed(6),
    });
  }
  if (!j.exceededTransferLimit && (j.features?.length ?? 0) < 1000) break;
}
const out = [...byLp.values()].sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(new URL("../data/landmarks.json", import.meta.url), JSON.stringify(out));
console.log(`wrote ${out.length} landmarks`);
