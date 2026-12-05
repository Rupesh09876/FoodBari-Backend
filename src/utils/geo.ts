import { ValidationError } from "./errors.js";

const EARTH_RADIUS_KM = 6371.0;

/**
 * Calculates the great-circle distance between two geographical coordinates
 * using the Haversine formula.
 *
 * @param lat1 Latitude of first point in degrees (-90 to 90)
 * @param lon1 Longitude of first point in degrees (-180 to 180)
 * @param lat2 Latitude of second point in degrees (-90 to 90)
 * @param lon2 Longitude of second point in degrees (-180 to 180)
 * @returns Distance in kilometres
 */
export function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  // 1. Validate that all coordinates are finite numbers
  if (
    typeof lat1 !== "number" ||
    typeof lon1 !== "number" ||
    typeof lat2 !== "number" ||
    typeof lon2 !== "number" ||
    !Number.isFinite(lat1) ||
    !Number.isFinite(lon1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lon2)
  ) {
    throw new ValidationError(
      "All coordinates must be finite numerical values",
      "INVALID_COORDINATES"
    );
  }

  // 2. Validate latitude boundaries (-90 to 90)
  if (lat1 < -90 || lat1 > 90 || lat2 < -90 || lat2 > 90) {
    throw new ValidationError(
      "Latitude must be between -90 and 90 degrees",
      "INVALID_LATITUDE"
    );
  }

  // 3. Validate longitude boundaries (-180 to 180)
  if (lon1 < -180 || lon1 > 180 || lon2 < -180 || lon2 > 180) {
    throw new ValidationError(
      "Longitude must be between -180 and 180 degrees",
      "INVALID_LONGITUDE"
    );
  }

  // 4. Exact identical coordinates check (fast return, avoid float epsilon drift)
  if (lat1 === lat2 && lon1 === lon2) {
    return 0;
  }

  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;

  // 5. Shortest angular distance across longitude circle (handles antimeridian/international date line)
  let diffLon = lon2 - lon1;
  diffLon = ((((diffLon + 180) % 360) + 360) % 360) - 180;
  const dLon = diffLon * toRad;

  const lat1Rad = lat1 * toRad;
  const lat2Rad = lat2 * toRad;

  const sinHalfDLat = Math.sin(dLat / 2);
  const sinHalfDLon = Math.sin(dLon / 2);

  const a =
    sinHalfDLat * sinHalfDLat +
    Math.cos(lat1Rad) * Math.cos(lat2Rad) * sinHalfDLon * sinHalfDLon;

  // 6. Clamp 'a' to [0, 1] to prevent floating point inaccuracies from producing NaN in sqrt
  const clampedA = Math.min(Math.max(a, 0), 1);
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));

  return EARTH_RADIUS_KM * c;
}

