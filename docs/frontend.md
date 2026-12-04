# Frontend conventions

## State and API

- All location state lives in the `StoreProvider` context (`frontend/src/state/store.tsx`, accessed with `useStore()`). Components shouldn't call `fetch` or the data functions in `api.ts` directly; add an action to the store instead. Importing `logInteraction` directly is fine.
- New endpoints go in `frontend/src/api.ts` using the shared `request()` helper.

## Interaction logging

- Log meaningful user actions with `logInteraction(event, metadata)` from `api.ts`.
- Event names must match `/^[a-z][a-z0-9_.:-]{1,63}$/` (e.g. `location_created`, `theme_changed`). The backend returns 422 for anything else.

## Use my location

The "Use my location" button in `AddLocationForm` calls the store's `addCurrentLocation()` action, with helpers in `src/geolocation.ts`. The flow:

1. The browser position is requested only on click (normal accuracy, 10 s timeout, positions up to 5 min old reused).
2. Positions outside Singapore's bounds (lat 1.1–1.5, lon 103.6–104.1, the same as the backend) are refused before any request.
3. The nearest area from `GET /api/areas` is chosen, and a location is created at **the area's centre**, never the raw position. If the area list can't be loaded, nothing is added.
4. A `409` (area already saved) selects the existing location and shows "<Area> is already saved".

Events: `geolocation_requested`, `geolocation_added`, `geolocation_already_saved`, `geolocation_denied`, `geolocation_outside_sg`, `geolocation_failed`.

Browsers only expose geolocation on secure origins. Chrome and Firefox treat `http://*.localhost` as secure, so `http://weather-starter.localhost:1355` works. **Safari** may block it on the plain-HTTP address; run with `PORTLESS_HTTPS=1 npm run dev` instead.

## Themes (`frontend/src/theme/`)

Adding a theme takes two steps:

1. Add an entry to `THEMES` in `themes.ts`, including its swatch and OneMap basemap style.
2. Add a matching `[data-theme='<id>'] { … }` CSS-variable block in `src/index.css`.

Optional fields: `daytimeMap` (a different basemap from 07:00 to 19:00 Singapore time) and `reactiveSky`. With `reactiveSky`, `SkyProvider` sets `<html data-sky>` to the selected location's mood, and `SkyBackdrop` cross-fades the `--sky-<mood>` gradients.

`ThemeProvider` sets `<html data-theme>` and saves the choice to localStorage. Style with the theme's CSS variables, not hard-coded colours.

## Map (`frontend/src/components/map/`)

- Leaflet/react-leaflet with OneMap tiles, which cover Singapore only.
- Pins show saved locations only. Users add locations **through the add-location form, never by clicking the map**.
