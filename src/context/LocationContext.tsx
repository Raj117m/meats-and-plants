import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { api } from '../api';
import { formatDistance, getAccuratePosition, evaluateGeofenceRule, type GeoPosition, type MockGeoMode, checkAtCafe } from '../utils/geo';
import { useSyncRefresh } from '../utils/useSyncRefresh';

export type { MockGeoMode };

interface LocationContextType {
  userLocation: GeoPosition | null;
  distanceM: number;
  isInsideGeofence: boolean;
  isWeakGps: boolean;
  permissionStatus: 'granted' | 'prompt' | 'denied' | 'idle';
  storeCoords: { lat: number; lng: number; radius: number };
  mockMode: MockGeoMode;
  setMockMode: (mode: MockGeoMode) => void;
  statusPillState: 'green' | 'red' | 'grey';
  statusText: string;
  isLocating: boolean;
  locatingAccuracy: number | null;
  refreshLocation: (timeoutMs?: number) => Promise<GeoPosition | null>;
  requestLiveLocation: () => Promise<{ success: boolean; error?: string }>;
  stopSharingLocation: () => void;
  showHelpModal: boolean;
  setShowHelpModal: (show: boolean) => void;
  reloadStoreSettings: () => Promise<void>;
}

const LocationContext = createContext<LocationContextType | undefined>(undefined);

export const LocationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [storeCoords, setStoreCoords] = useState<{ lat: number; lng: number; radius: number }>({
    lat: 19.2584498,
    lng: 72.977272,
    radius: 150
  });

  // Production: always use the phone's real GPS. Clear any old simulator choice left on this phone.
  const [mockMode, setMockModeState] = useState<MockGeoMode>(() => {
    if (typeof window !== 'undefined') {
      try { localStorage.removeItem('mp_geo_mode'); } catch {}
      window.__MOCK_GEO_MODE = 'real';
    }
    return 'real';
  });

  const [userLocation, setUserLocation] = useState<GeoPosition | null>(null);
  const [permissionStatus, setPermissionStatus] = useState<'granted' | 'prompt' | 'denied' | 'idle'>('idle');
  const [showHelpModal, setShowHelpModal] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [locatingAccuracy, setLocatingAccuracy] = useState<number | null>(null);

  // Only 'real' (live GPS) and 'off' (staff stopped sharing) are used. Nothing is saved on the phone.
  const setMockMode = useCallback((mode: MockGeoMode) => {
    const next: MockGeoMode = mode === 'off' ? 'off' : 'real';
    setMockModeState(next);
    if (typeof window !== 'undefined') {
      window.__MOCK_GEO_MODE = next;
    }
    if (next === 'off') {
      setUserLocation(null);
      setPermissionStatus('denied');
    }
  }, []);

  const stopSharingLocation = useCallback(() => {
    setMockMode('off');
  }, [setMockMode]);

  const loadStoreSettings = useCallback(async () => {
    try {
      const s = await api.getSettings();
      if (s) {
        setStoreCoords({
          lat: s.store_lat || 19.2584498,
          lng: s.store_lng || 72.977272,
          radius: s.geofence_radius || 150
        });
      }
    } catch {
      // fallback
    }
  }, []);

  // Accurate GPS Reader with live progress
  const refreshLocation = useCallback(async (timeoutMs: number = 8000): Promise<GeoPosition | null> => {
    setIsLocating(true);
    setLocatingAccuracy(null);
    try {
      const pos = await getAccuratePosition({
        storeLat: storeCoords.lat,
        storeLng: storeCoords.lng,
        timeoutMs,
        stopAccuracyThreshold: 30,
        onProgress: (acc) => {
          setLocatingAccuracy(acc);
        }
      });
      setUserLocation(pos);
      setPermissionStatus('granted');
      return pos;
    } catch (err: any) {
      setUserLocation(null);
      if (err?.code === 1) { // PERMISSION_DENIED or stopped sharing
        setPermissionStatus('denied');
      } else {
        setPermissionStatus('prompt');
      }
      return null;
    } finally {
      setIsLocating(false);
      setLocatingAccuracy(null);
    }
  }, [storeCoords.lat, storeCoords.lng]);

  const requestLiveLocation = useCallback(async (): Promise<{ success: boolean; error?: string }> => {
    // Reset to real mode
    setMockModeState('real');
    if (typeof window !== 'undefined') {
      window.__MOCK_GEO_MODE = 'real';
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setPermissionStatus('denied');
      setUserLocation(null);
      setShowHelpModal(true);
      return { success: false, error: 'Geolocation is not supported by your browser.' };
    }

    setIsLocating(true);
    setLocatingAccuracy(null);

    try {
      const pos = await getAccuratePosition({
        storeLat: storeCoords.lat,
        storeLng: storeCoords.lng,
        timeoutMs: 8000,
        stopAccuracyThreshold: 30,
        onProgress: (acc) => {
          setLocatingAccuracy(acc);
        }
      });
      setUserLocation(pos);
      setPermissionStatus('granted');
      return { success: true };
    } catch (err: any) {
      setUserLocation(null);
      setPermissionStatus('denied');
      setShowHelpModal(true);
      return {
        success: false,
        error:
          err.code === 1
            ? 'Location permission was denied or blocked in your browser settings.'
            : err.message || 'Unable to retrieve location.'
      };
    } finally {
      setIsLocating(false);
      setLocatingAccuracy(null);
    }
  }, [storeCoords.lat, storeCoords.lng]);

  useEffect(() => {
    loadStoreSettings();
  }, [loadStoreSettings]);
  // the owner moved the café pin or changed the radius
  useSyncRefresh(loadStoreSettings);

  useEffect(() => {
    refreshLocation();
  }, [mockMode, storeCoords.lat, storeCoords.lng, refreshLocation]);

  // Keep the GPS warm and the green/red pill current while the app is open.
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') refreshLocation(8000);
    }, 30000);
    return () => clearInterval(id);
  }, [refreshLocation]);

  // Compute v4 Decision Rule:
  // distance = haversine(user, store)
  // Allow if distance - min(accuracy, 50) <= radius
  let distanceM = Infinity;
  let isInsideGeofence = false;
  let isWeakGps = false;

  if (userLocation && permissionStatus === 'granted') {
    const check = checkAtCafe(userLocation, storeCoords);
    distanceM = check.distance;
    isWeakGps = check.weak;
    isInsideGeofence = check.ok;
  }

  let statusPillState: 'green' | 'red' | 'grey' = 'grey';
  let statusText = 'Location off. Tap to allow';

  if (permissionStatus === 'denied' || mockMode === 'off') {
    statusPillState = 'grey';
    statusText = 'Location blocked. Check-in locked';
  } else if (!userLocation) {
    statusPillState = 'grey';
    statusText = 'Location off. Tap to allow';
  } else if (isWeakGps) {
    statusPillState = 'red';
    statusText = `Weak GPS signal (±${Math.round(userLocation.accuracy)}m). Step near a window and retry.`;
  } else if (isInsideGeofence) {
    statusPillState = 'green';
    statusText = `📍 You're at Meats & Plants (${formatDistance(distanceM)})`;
  } else {
    statusPillState = 'red';
    statusText = `📍 You're ${formatDistance(distanceM)} away from Meats & Plants. Entry locked`;
  }

  return (
    <LocationContext.Provider
      value={{
        userLocation,
        distanceM,
        isInsideGeofence,
        isWeakGps,
        permissionStatus,
        storeCoords,
        mockMode,
        setMockMode,
        statusPillState,
        statusText,
        isLocating,
        locatingAccuracy,
        refreshLocation,
        requestLiveLocation,
        stopSharingLocation,
        showHelpModal,
        setShowHelpModal,
        reloadStoreSettings: loadStoreSettings
      }}
    >
      {children}
    </LocationContext.Provider>
  );
};

export const useLocation = () => {
  const context = useContext(LocationContext);
  if (!context) {
    throw new Error('useLocation must be used within a LocationProvider');
  }
  return context;
};

