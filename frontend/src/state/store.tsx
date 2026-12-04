import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  ApiRequestError,
  listAreas,
  listLocations,
  createLocation,
  deleteLocation,
  refreshLocation,
  logInteraction,
} from '../api';
import {
  GEOLOCATION_MESSAGES,
  GeolocationError,
  getCurrentPosition,
  isInSingapore,
  nearestArea,
} from '../geolocation';
import type {
  CreateLocationPayload,
  ForecastArea,
  GeolocationStatus,
  Location,
  ProviderProps,
  StoreValue,
} from '../types';

const AREAS_UNAVAILABLE = "Couldn't look up Singapore areas. Try again shortly.";
const NOTICE_MS = 5000;

const StoreContext = createContext<StoreValue | null>(null);

export function StoreProvider({ children }: ProviderProps) {
  const [locations, setLocations] = useState<Location[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [refreshingId, setRefreshingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [geolocation, setGeolocation] = useState<GeolocationStatus>({ state: 'idle' });
  const geolocating = useRef(false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (): Promise<Location[]> => {
    try {
      const data = await listLocations();
      setLocations(data.locations);
      setError(null);
      return data.locations;
    } catch (err) {
      setError(err);
      return [];
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load-on-mount syncs API → React state
    load().then((next) => {
      if (next.length > 0) setSelectedId((current) => current ?? next[0].id);
    });
  }, [load]);

  const effectiveSelectedId = (() => {
    if (locations.length === 0) return null;
    return locations.some((l) => l.id === selectedId) ? selectedId : locations[0].id;
  })();

  const create = useCallback(
    async (payload: CreateLocationPayload) => {
      setError(null);
      logInteraction('location_create_submitted', payload);
      try {
        const created = await createLocation(payload);
        const next = await load();
        const targetId = created?.id ?? next[next.length - 1]?.id;
        if (targetId) setSelectedId(targetId);
        setIsAdding(false);
        logInteraction('location_created', {
          locationId: targetId,
          latitude: created.latitude,
          longitude: created.longitude,
        });
      } catch (err) {
        setError(err);
        logInteraction('location_create_failed', {
          latitude: payload.latitude,
          longitude: payload.longitude,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
        throw err;
      }
    },
    [load],
  );

  const clearGeolocationStatus = useCallback(() => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = null;
    if (!geolocating.current) setGeolocation({ state: 'idle' });
  }, []);

  // "Use my location": position → Singapore check → nearest forecast area → create at its centre.
  const addCurrentLocation = useCallback(async () => {
    if (geolocating.current) return;
    geolocating.current = true;
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setGeolocation({ state: 'locating' });
    logInteraction('geolocation_requested');

    const fail = (message: string, reason: string) => {
      setGeolocation({ state: 'error', message });
      logInteraction(reason === 'denied' ? 'geolocation_denied' : 'geolocation_failed', {
        reason,
      });
    };

    try {
      let coords: GeolocationCoordinates;
      try {
        coords = await getCurrentPosition();
      } catch (err) {
        const reason = err instanceof GeolocationError ? err.reason : 'unavailable';
        fail(GEOLOCATION_MESSAGES[reason], reason);
        return;
      }

      // Checked on the raw position, before snapping; no request is made for outside positions.
      if (!isInSingapore(coords.latitude, coords.longitude)) {
        setGeolocation({ state: 'error', message: 'You appear to be outside Singapore.' });
        logInteraction('geolocation_outside_sg');
        return;
      }

      let area: ForecastArea | null;
      try {
        const { areas } = await listAreas();
        area = nearestArea(areas, coords.latitude, coords.longitude);
      } catch (err) {
        fail(AREAS_UNAVAILABLE, err instanceof Error ? err.message : 'areas_unavailable');
        return;
      }
      // Never fall back to the raw position: an empty list is treated as unavailable.
      if (!area) {
        fail(AREAS_UNAVAILABLE, 'no_areas');
        return;
      }

      const payload = { latitude: area.latitude, longitude: area.longitude };
      try {
        const created = await createLocation(payload);
        await load();
        setSelectedId(created.id);
        setGeolocation({ state: 'idle' });
        setIsAdding(false);
        logInteraction('geolocation_added', { locationId: created.id, area: area.name });
      } catch (err) {
        if (!(err instanceof ApiRequestError && err.status === 409)) {
          fail(err instanceof Error ? err.message : 'Could not add location', 'create_failed');
          return;
        }
        const next = await load();
        const existing = next.find(
          (l) =>
            Math.abs(l.latitude - payload.latitude) < 1e-9 &&
            Math.abs(l.longitude - payload.longitude) < 1e-9,
        );
        if (existing) setSelectedId(existing.id);
        setGeolocation({ state: 'notice', message: `${area.name} is already saved` });
        noticeTimer.current = setTimeout(() => {
          noticeTimer.current = null;
          setGeolocation({ state: 'idle' });
        }, NOTICE_MS);
        logInteraction('geolocation_already_saved', { locationId: existing?.id, area: area.name });
      }
    } finally {
      geolocating.current = false;
    }
  }, [load]);

  const refresh = useCallback(
    async (id: number) => {
      setRefreshingId(id);
      setError(null);
      logInteraction('location_refresh_clicked', { locationId: id });
      try {
        await refreshLocation(id);
        await load();
        logInteraction('location_refreshed', { locationId: id });
      } catch (err) {
        setError(err);
        logInteraction('location_refresh_failed', {
          locationId: id,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
      } finally {
        setRefreshingId(null);
      }
    },
    [load],
  );

  const remove = useCallback(
    async (id: number) => {
      setDeletingId(id);
      setError(null);
      logInteraction('location_delete_clicked', { locationId: id });
      try {
        await deleteLocation(id);
        // If the deleted card was selected, clear it so selection falls back to the first location.
        setSelectedId((current) => (current === id ? null : current));
        await load();
        logInteraction('location_deleted', { locationId: id });
      } catch (err) {
        setError(err);
        logInteraction('location_delete_failed', {
          locationId: id,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
      } finally {
        setDeletingId(null);
      }
    },
    [load],
  );

  const value: StoreValue = {
    locations,
    selectedId: effectiveSelectedId,
    isAdding,
    isLoading,
    refreshingId,
    deletingId,
    error,
    select: setSelectedId,
    setAdding: (nextIsAdding) => {
      setIsAdding(nextIsAdding);
      if (nextIsAdding) logInteraction('location_form_opened');
      else clearGeolocationStatus();
    },
    create,
    geolocation,
    addCurrentLocation,
    clearGeolocationStatus,
    refresh,
    remove,
  };

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside StoreProvider');
  return ctx;
}

export function useSelectedLocation(): Location | null {
  const { locations, selectedId } = useStore();
  return locations.find((l) => l.id === selectedId) ?? null;
}
