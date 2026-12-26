// Real roads and boat lines for the maps: node tools/make-routes.mjs   (run it after changing a route in loops.js)
// Reads the stops in loops.js, asks OSRM (OpenStreetMap roads and ferries) for each new leg, writes routes.js.
// A leg that is missing from routes.js shows as a straight dotted line on the site until this has run.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f, name) => new Function(fs.readFileSync(path.join(root, f), "utf8").replace(/^\uFEFF/, "") + `;return ${name}`)();
const LOOPS = read("loops.js", "LOOPS");
const old = fs.existsSync(path.join(root, "routes.js")) ? read("routes.js", "ROADS") : {};
const CAR = "https://router.project-osrm.org/route/v1/driving", FOOT = "https://routing.openstreetmap.de/routed-foot/route/v1/foot";

// Harbours and airports. Legs a car can't do alone: "from > to": hops, the last one ends at the stop itself.
// car / foot (foot also takes the small public boats), boat: straight over the water, fly: plane.
const BANGSAL = [-8.3975, 116.0855], TANO = [-8.55, 116.83], SUMBAWA_BESAR = [-8.4835, 117.413], SINGKIL = [2.29, 97.8], AJIBATA = [2.6555, 98.9365], KUCHING_AIRPORT = [1.487, 110.342];
const HOPS = {
  "Senaru > Gili Trawangan": [["car", BANGSAL], ["foot"]],
  "Malimbu Hill > Gili Trawangan": [["car", BANGSAL], ["foot"]],
  "Gili Trawangan > Gili Meno": [["foot"]],
  "Gili Meno > Gili Air": [["foot"]],
  "Poto Tano, Sumbawa > Kenawa island": [["boat"]],
  "Kenawa island > Moyo island": [["boat", TANO], ["car", SUMBAWA_BESAR], ["boat"]],
  "Moyo island > Lakey Peak": [["boat", SUMBAWA_BESAR], ["car"]],
  "Sipiso-piso waterfall > Samosir, Lake Toba": [["car", AJIBATA], ["boat"]],
  "Singkil > Pulau Besar": [["boat"]],
  "Pulau Besar > Ketambe": [["boat", SINGKIL], ["car"]],
  "Waisai > Arborek": [["boat", [-0.5, 130.83], [-0.545, 130.76], [-0.575, 130.6]], ["boat"]],
  "Arborek > Kri": [["boat", [-0.575, 130.6]], ["boat"]],
  "Kri > Piaynemo": [["boat", [-0.575, 130.6], [-0.58, 130.45]], ["boat"]],
  "Piaynemo > Wayag": [["boat"]],
  "Bako National Park > Sandakan": [["car", KUCHING_AIRPORT], ["fly"]]
};

const wait = ms => new Promise(r => setTimeout(r, ms));
const r4 = p => p.map(v => Math.round(v * 1e4) / 1e4);
// Douglas-Peucker: drops points closer than ~90 m to the line
function thin(p, tol = 0.0008) {
  if (p.length < 3) return p;
  const [a, b] = [p[0], p.at(-1)], dx = b[0] - a[0], dy = b[1] - a[1], n = Math.hypot(dx, dy);
  let far = 0, k = 0;
  for (let i = 1; i < p.length - 1; i++) {
    const d = n ? Math.abs(dy * (p[i][0] - a[0]) - dx * (p[i][1] - a[1])) / n : Math.hypot(p[i][0] - a[0], p[i][1] - a[1]);
    if (d > far) { far = d; k = i; }
  }
  return far <= tol ? [a, b] : [...thin(p.slice(0, k + 1), tol).slice(0, -1), ...thin(p.slice(k), tol)];
}
async function ask(base, a, b) {
  await wait(1000);                                   // both servers are free and shared: one question a second
  const res = await fetch(`${base}/${a[1]},${a[0]};${b[1]},${b[0]}?overview=false&geometries=geojson&steps=true`, { signal: AbortSignal.timeout(20000) });
  const j = await res.json();
  if (j.code !== "Ok") throw new Error(j.code);
  const out = [];                                     // joined steps, split where the road becomes a ferry
  for (const s of j.routes[0].legs[0].steps) {
    const kind = s.mode === "ferry" ? "boat" : "road", pts = s.geometry.coordinates.map(([x, y]) => [y, x]);
    if (out.at(-1)?.[0] === kind) out.at(-1)[1].push(...pts.slice(1)); else out.push([kind, pts]);
  }
  // from pin to pin; a stop more than 3 km from any road (Bako, a park by the sea) is reached by boat
  const [s, e] = j.waypoints.map(w => w.distance > 3000), first = out[0][1][0], last = out.at(-1)[1].at(-1);
  if (s) out.unshift(["boat", [a, first]]); else out[0][1].unshift(a);
  if (e) out.push(["boat", [last, b]]); else out.at(-1)[1].push(b);
  return out;
}
async function leg(a, b) {
  const hops = HOPS[`${a[2]} > ${b[2]}`] || [["car"]], out = [];
  let at = a.slice(0, 2);
  for (const [how, ...via] of hops) {
    const to = via.length ? via : [b.slice(0, 2)];
    if (how === "car" || how === "foot") out.push(...await ask(how === "car" ? CAR : FOOT, at, to[0]));
    else out.push([how === "fly" ? "fly" : "boat", [at, ...to]]);
    at = to.at(-1);
  }
  return out.map(([k, p]) => [k, thin(p).map(r4)]);
}

const roads = {}; let made = 0;
for (const l of LOOPS) for (const t of l.trips) for (let i = 1; i < t.route.length; i++) {
  const a = t.route[i - 1], b = t.route[i], key = [a[0], a[1], b[0], b[1]].join();
  if (roads[key]) continue;
  if (old[key]) { roads[key] = old[key]; continue; }
  try { roads[key] = await leg(a, b); made++; } catch (e) { console.log(`no route, stays straight: ${a[2]} > ${b[2]} (${e.message})`); }
}
fs.writeFileSync(path.join(root, "routes.js"), "// Made by tools/make-routes.mjs from OpenStreetMap data (© OpenStreetMap contributors, ODbL). Don't edit by hand.\nconst ROADS = {\n"
  + Object.entries(roads).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n") + "\n};\n");
console.log(`${Object.keys(roads).length} legs, ${made} new, ${Object.values(roads).flat().reduce((n, x) => n + x[1].length, 0)} points`);
