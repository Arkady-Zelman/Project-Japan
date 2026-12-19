/**
 * The one projection shared by the land slab, labels, assets and terminals.
 *
 * Mercator, scaled so one world unit is one kilometre at the reference
 * latitude (36N, the middle of Honshu). World axes: +x east, +y up, -z north.
 * Away from 36N, one world unit is cos(lat)/cos(36N) km on the ground; the
 * scale bar corrects for that.
 */

const R_KM = 6371.0088;
const LON0 = 137.0;
const LAT0 = 36.0;
const DEG = Math.PI / 180;
const K0 = R_KM * Math.cos(LAT0 * DEG);
const Y0 = Math.log(Math.tan(Math.PI / 4 + (LAT0 * DEG) / 2));

/** Projected plane coordinates: x east, y north (km at LAT0). */
export function project(lon: number, lat: number): [number, number] {
  const x = K0 * (lon - LON0) * DEG;
  const y = K0 * (Math.log(Math.tan(Math.PI / 4 + (lat * DEG) / 2)) - Y0);
  return [x, y];
}

/** Inverse of `project`. */
export function unproject(x: number, y: number): [number, number] {
  const lon = LON0 + x / K0 / DEG;
  const lat = (2 * Math.atan(Math.exp(y / K0 + Y0)) - Math.PI / 2) / DEG;
  return [lon, lat];
}

/** True ground kilometres per world unit at latitude `lat`. */
export function kmPerUnitAt(lat: number): number {
  return Math.cos(lat * DEG) / Math.cos(LAT0 * DEG);
}
