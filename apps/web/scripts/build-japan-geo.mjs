/**
 * Build-time script: fetch Japan prefectures TopoJSON, merge them into the
 * nine JEPX grid areas plus Okinawa ("OK", kept at its true position), simplify,
 * and emit lon/lat rings for the WebGL asset map:
 *
 *   apps/web/src/lib/assetmap/japan-geo.ts
 *
 * Unlike build-japan-paths.mjs this emits *unprojected* lon/lat so the scene
 * can apply one projection shared with asset coordinates at runtime.
 *
 * Run once after deps change:
 *   cd apps/web && node scripts/build-japan-geo.mjs
 *
 * Source: dataofjapan/land japan.topojson (MIT). https://github.com/dataofjapan/land
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { feature, merge } from "topojson-client";

const TOPOJSON_URL =
  "https://raw.githubusercontent.com/dataofjapan/land/master/japan.topojson";

// JIS X 0401 prefecture codes -> grid area. Shizuoka goes whole to TK (the
// Fuji-river 50/60 Hz split is ignored, as in build-japan-paths.mjs).
const AREAS = {
  HK: { name: "Hokkaido", prefs: [1] },
  TH: { name: "Tohoku", prefs: [2, 3, 4, 5, 6, 7, 15] },
  TK: { name: "Tokyo", prefs: [8, 9, 10, 11, 12, 13, 14, 19, 22] },
  CB: { name: "Chubu", prefs: [20, 21, 23, 24] },
  HR: { name: "Hokuriku", prefs: [16, 17, 18] },
  KS: { name: "Kansai", prefs: [25, 26, 27, 28, 29, 30] },
  CG: { name: "Chugoku", prefs: [31, 32, 33, 34, 35] },
  SK: { name: "Shikoku", prefs: [36, 37, 38, 39] },
  KY: { name: "Kyushu", prefs: [40, 41, 42, 43, 44, 45, 46] },
  OK: { name: "Okinawa", prefs: [47] },
};

/** Douglas-Peucker tolerance in degrees (~1.1 km N-S). */
const TOLERANCE_DEG = 0.01;
/** Drop islands smaller than this planar area, deg^2 (~6 km^2 at 35N). */
const MIN_AREA_DEG2 = 0.0006;
/** Coordinate precision in the output. */
const DECIMALS = 3;

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = resolve(__dirname, "../src/lib/assetmap/japan-geo.ts");

function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    a += (xj + xi) * (yj - yi);
  }
  return Math.abs(a / 2);
}

function perpDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function douglasPeucker(points, tol) {
  if (points.length < 3) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let maxD = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = perpDist(points[i], points[s], points[e]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

function simplifyRing(ring) {
  // Ring is closed (first == last). Simplify the open path, then re-close.
  const open = ring.slice(0, -1);
  const simplified = douglasPeucker(open, TOLERANCE_DEG);
  const f = 10 ** DECIMALS;
  const rounded = [];
  for (const [x, y] of simplified) {
    const p = [Math.round(x * f) / f, Math.round(y * f) / f];
    const last = rounded[rounded.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) rounded.push(p);
  }
  return rounded; // open ring, no closing duplicate
}

async function main() {
  console.log(`Fetching ${TOPOJSON_URL} ...`);
  const res = await fetch(TOPOJSON_URL);
  if (!res.ok) throw new Error(`fetch failed: ${res.status} ${res.statusText}`);
  const topo = await res.json();
  const key = Object.keys(topo.objects)[0];
  if (!key) throw new Error("topojson has no objects");
  const prefObject = topo.objects[key];

  // Sanity: Okinawa should be at its true position (~26N, ~128E), not inset.
  const okFeat = feature(topo, prefObject).features.find((f) => f.properties?.id === 47);
  if (okFeat) {
    const c = JSON.stringify(okFeat.geometry.coordinates).match(/-?\d+\.\d+/g).map(Number);
    const lats = c.filter((_, i) => i % 2 === 1);
    console.log(`Okinawa lat range ${Math.min(...lats).toFixed(2)}..${Math.max(...lats).toFixed(2)}`);
  }

  const areas = [];
  let totalPts = 0;
  for (const [code, { name, prefs }] of Object.entries(AREAS)) {
    const geoms = prefObject.geometries.filter((g) => prefs.includes(g.properties?.id));
    if (geoms.length !== prefs.length) {
      console.warn(`! ${code}: matched ${geoms.length}/${prefs.length} prefectures`);
    }
    const merged = merge(topo, geoms); // MultiPolygon
    const polygons = [];
    for (const poly of merged.coordinates) {
      const outer = poly[0];
      if (!outer || ringArea(outer) < MIN_AREA_DEG2) continue;
      const rings = [];
      for (const ring of poly) {
        if (ringArea(ring) < MIN_AREA_DEG2) continue;
        const s = simplifyRing(ring);
        if (s.length >= 3) rings.push(s);
      }
      if (rings.length && rings[0].length >= 3) {
        polygons.push(rings);
        totalPts += rings.reduce((n, r) => n + r.length, 0);
      }
    }
    areas.push({ code, name, polygons });
    console.log(`✓ ${code} (${name}) ${polygons.length} polygons`);
  }

  const body = areas
    .map(
      (a) =>
        `  { code: "${a.code}", name: "${a.name}", polygons: ${JSON.stringify(a.polygons)} },`,
    )
    .join("\n");

  const out = `/**
 * GENERATED by apps/web/scripts/build-japan-geo.mjs — DO NOT EDIT.
 * Re-run: \`cd apps/web && node scripts/build-japan-geo.mjs\`.
 *
 * Simplified lon/lat outlines of the nine JEPX grid areas plus Okinawa ("OK",
 * true position). Each polygon is [outerRing, ...holes]; rings are open
 * (no closing duplicate) arrays of [lon, lat].
 * Douglas-Peucker tolerance ${TOLERANCE_DEG} deg; islands under ${MIN_AREA_DEG2} deg^2 dropped.
 * Source: dataofjapan/land japan.topojson (MIT).
 */

import type { AreaCode } from "./types";

export type GeoRing = [number, number][];
export type GeoArea = { code: AreaCode; name: string; polygons: GeoRing[][] };

export const JAPAN_AREAS: readonly GeoArea[] = [
${body}
];
`;
  mkdirSync(dirname(OUT_PATH), { recursive: true });
  writeFileSync(OUT_PATH, out, "utf8");
  console.log(`\nWrote ${OUT_PATH} (${totalPts} points, ${(out.length / 1024).toFixed(0)} KiB)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
