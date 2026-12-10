/**
 * Geolocation & Geofence Utilities for Meats & Plants v4
 * Accurate GPS reading collector, Haversine formula, URL parsing, and Leaflet helpers
 */

export interface GeoPosition {
  lat: number;
  lng: number;
  accuracy: number;
  mocked?: boolean;
}

export function calculateDistanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return Infinity;
  const numLat1 = Number(lat1);
  const numLon1 = Number(lon1);
  const numLat2 = Number(lat2);
  const numLon2 = Number(lon2);
  if (isNaN(numLat1) || isNaN(numLon1) || isNaN(numLat2) || isNaN(numLon2)) return Infinity;

  const R = 6371000; // Earth radius in meters
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(numLat2 - numLat1);
  const dLon = toRad(numLon2 - numLon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(numLat1)) * Math.cos(toRad(numLat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

export function formatDistance(meters: number): string {
  if (!isFinite(meters)) return 'Unknown distance';
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(1)} km`;
  }
  return `${Math.round(meters)} m`;
}

export type MockGeoMode = 'real' | 'inside' | 'away' | 'off';

declare global {
  interface Window {
    __MOCK_GEO_MODE?: MockGeoMode;
    __CAFE_COORDS?: { lat: number; lng: number; radius: number };
  }
}

/**
 * Parses raw coordinates or Google Maps link formats:
 * - @lat,lng (e.g. /@19.260423,72.979444,17z)
 * - ?q=lat,lng or &q=lat,lng
 * - !3d... and !4d... (e.g. !3d19.260423!4d72.979444)
 * - Raw "19.260423, 72.979444" or "19.260423 72.979444"
 */
export function parseCoordinatesFromInput(input: string): { lat: number; lng: number } | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();

  // 1. Google Maps data format: !3d<lat>!4d<lng>
  const d3dMatch = trimmed.match(/!3d(-?\d+(?:\.\d+)?)(?:!4d|.*?)(?:!4d(-?\d+(?:\.\d+)?))/);
  if (d3dMatch && d3dMatch[1] && d3dMatch[2]) {
    const lat = parseFloat(d3dMatch[1]);
    const lng = parseFloat(d3dMatch[2]);
    if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return { lat, lng };
    }
  }

  // 2. Google Maps URL with @lat,lng
  const atMatch = trimmed.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (atMatch && atMatch[1] && atMatch[2]) {
    const lat = parseFloat(atMatch[1]);
    const lng = parseFloat(atMatch[2]);
    if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return { lat, lng };
    }
  }

  // 3. Query param ?q=lat,lng or &q=lat,lng or ?ll=lat,lng
  const queryMatch = trimmed.match(/[?&](?:q|ll|query|center)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i);
  if (queryMatch && queryMatch[1] && queryMatch[2]) {
    const lat = parseFloat(queryMatch[1]);
    const lng = parseFloat(queryMatch[2]);
    if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return { lat, lng };
    }
  }

  // 4. Raw coordinate string: "19.260423, 72.979444" or "19.260423 72.979444"
  const rawMatch = trimmed.match(/^\s*\(?\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*\)?\s*$/);
  if (rawMatch && rawMatch[1] && rawMatch[2]) {
    const lat = parseFloat(rawMatch[1]);
    const lng = parseFloat(rawMatch[2]);
    if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return { lat, lng };
    }
  }

  // 5. Fallback regex to find any floating point coordinate pair in the string
  const anyPair = trimmed.match(/(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/);
  if (anyPair && anyPair[1] && anyPair[2]) {
    const lat = parseFloat(anyPair[1]);
    const lng = parseFloat(anyPair[2]);
    if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return { lat, lng };
    }
  }

  return null;
}

export interface AccuratePositionOptions {
  timeoutMs?: number; // default 8000
  stopAccuracyThreshold?: number; // default 30m
  onProgress?: (accuracy: number, readingsCount: number) => void;
  storeLat?: number;
  storeLng?: number;
}

// One GPS watcher shared by the whole app. It keeps running while the app is in use, so by the time
// someone taps Start Shift the phone already has a good fix. (Starting cold on every tap is what
// made the first few taps fail with "Weak GPS": a phone's first fix is rough and improves over seconds.)
interface Reading { pos: GeoPosition; at: number }
let readings: Reading[] = [];
let watchId: number | null = null;
let lastUsed = 0;
let denied = false;
const listeners = new Set<() => void>();
const FRESH_MS = 45000; // a reading older than this is not trusted
const IDLE_STOP_MS = 3 * 60 * 1000;

function bestRecent(): GeoPosition | null {
  const cutoff = Date.now() - FRESH_MS;
  readings = readings.filter((r) => r.at >= cutoff);
  let best: GeoPosition | null = null;
  readings.forEach((r) => {
    if (!best || r.pos.accuracy < best.accuracy) best = r.pos;
  });
  return best;
}

function ensureWatch() {
  lastUsed = Date.now();
  if (watchId !== null || typeof navigator === 'undefined' || !navigator.geolocation) return;
  denied = false;
  watchId = navigator.geolocation.watchPosition(
    (p) => {
      denied = false;
      readings.push({
        at: Date.now(),
        pos: { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, mocked: false }
      });
      listeners.forEach((fn) => fn());
    },
    (err) => {
      if (err.code === 1) {
        denied = true;
        stopWatch();
      }
      listeners.forEach((fn) => fn());
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 }
  );
}

function stopWatch() {
  if (watchId !== null && typeof navigator !== 'undefined') navigator.geolocation.clearWatch(watchId);
  watchId = null;
}

if (typeof window !== 'undefined') {
  setInterval(() => {
    if (watchId !== null && Date.now() - lastUsed > IDLE_STOP_MS) stopWatch();
  }, 30000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') stopWatch();
  });
}

/**
 * Accurate GPS reader. Uses the shared watcher and returns as soon as the fix is good:
 *  - at once if a recent reading is within the threshold (30 m by default);
 *  - after 4 s if the best reading is within 80 m;
 *  - otherwise the best reading when the time runs out (the caller decides if it is good enough).
 * It only fails when no reading arrived at all, or location was denied.
 */
export async function getAccuratePosition(
  options: AccuratePositionOptions = {}
): Promise<GeoPosition> {
  const mockMode = typeof window !== 'undefined' ? window.__MOCK_GEO_MODE || 'real' : 'real';

  if (mockMode === 'off') {
    const error: any = new Error('Location sharing stopped / permission denied.');
    error.code = 1; // PERMISSION_DENIED
    throw error;
  }
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    const err: any = new Error('Geolocation is not supported by your browser.');
    err.code = 1;
    throw err;
  }

  const timeoutDuration = options.timeoutMs ?? 8000;
  const threshold = options.stopAccuracyThreshold ?? 30;
  const startedAt = Date.now();
  let count = 0;
  ensureWatch();

  return new Promise((resolve, reject) => {
    let done = false;
    let tick: ReturnType<typeof setInterval> | null = null;
    const finish = (pos: GeoPosition | null, err?: any) => {
      if (done) return;
      done = true;
      listeners.delete(check);
      if (tick) clearInterval(tick);
      if (pos) resolve(pos);
      else reject(err);
    };
    const check = () => {
      lastUsed = Date.now();
      if (denied) {
        const e: any = new Error('Location permission was denied or blocked in your browser settings.');
        e.code = 1;
        return finish(null, e);
      }
      const best = bestRecent();
      if (best) {
        count++;
        if (options.onProgress) options.onProgress(best.accuracy, count);
        const waited = Date.now() - startedAt;
        if (best.accuracy <= threshold || (best.accuracy <= 80 && waited >= 4000)) return finish(best);
      }
      if (Date.now() - startedAt >= timeoutDuration) {
        if (best) return finish(best);
        const e: any = new Error('Could not get a GPS reading yet. Keep the app open for a few seconds and try again.');
        e.code = 3;
        return finish(null, e);
      }
    };
    listeners.add(check);
    tick = setInterval(check, 500);
    check();
  });
}

export async function getCurrentPosition(storeLat = 19.2584498, storeLng = 72.977272): Promise<GeoPosition> {
  return getAccuratePosition({ storeLat, storeLng, timeoutMs: 5000 });
}

/**
 * v4 Decision Rule:
 * Allow if distance - min(accuracy, 50) <= radius
 * If accuracy > 150m, weak GPS signal
 * If distance >= radius * 0.75, close to edge of circle
 */
export function evaluateGeofenceRule(distanceM: number, accuracy: number, radiusM: number) {
  const effectiveDistance = distanceM - Math.min(accuracy, 50);
  const isAllowed = effectiveDistance <= radiusM;
  const isWeakSignal = accuracy > 150;
  const isEdge = distanceM >= radiusM * 0.75 && distanceM <= radiusM + 15;

  return {
    isAllowed,
    effectiveDistance,
    isWeakSignal,
    isEdge
  };
}

/**
 * The one check for "is this phone at the café": a good enough GPS fix inside the radius
 * set by the owner, allowing up to 50 m of GPS error.
 */
export function checkAtCafe(
  pos: { lat: number; lng: number; accuracy?: number },
  cafe: { lat: number; lng: number; radius: number }
) {
  const distance = calculateDistanceMeters(pos.lat, pos.lng, cafe.lat, cafe.lng);
  const rule = evaluateGeofenceRule(distance, pos.accuracy || 0, cafe.radius);
  return { ok: rule.isAllowed && !rule.isWeakSignal, weak: rule.isWeakSignal, distance };
}
