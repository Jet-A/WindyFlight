# WindyFlight

WindyFlight is a Windy plugin project for visual flight rules (VFR) flight planning. Its goal is to show vertical weather and cloud cross-sections along a planned route.

## Plan a route

Under the distance slider, **Cloud layers & route details** controls the cloud base estimate, ceiling proxy, low/middle/high cloud cover and visibility. Click a band to pin a forecast sample. Lighter shading means more cloud or greater visibility (visibility shading saturates at 10 SM). Dots and squares mark the lowest available pressure levels with at least 15% and 62.5% modeled cloud cover respectively. These thresholds are visualization choices. Neither establishes a reported ceiling, cloud clearance or an exact base. Gaps can conceal lower cloud. Chart elevations use MSL and the height readouts use forecast terrain at the nearest sample. These markers do not affect schedule or altitude rankings.

1. Open WindyFlight in Windy developer mode. Add waypoints on the map, enter latitude and longitude, or import a GPX route. Reorder or remove waypoints in the route list.
2. Enter the outbound departure in UTC and your estimated ground speed. For a round trip, enter a separate return departure and ground speed. The return follows the same waypoints in reverse. The planner rejects a return departure earlier than the estimated outbound arrival.
3. Analyze the route and switch between outbound and return. The cross-section shows clouds, temperature, or along-track wind over sampled terrain and labels distance and UTC passage time. Change the vertical scale independently of the cruise altitudes you screen. Select a chart column or waypoint to inspect the forecast there, or select a cruise option to draw it across the section.

Use **Expand chart** to fit the route above a wide bottom panel. **Full height** gives the chart most of the window. Press Escape or **Return to planner** to dock it again. Hover or drag the distance slider to move the gold marker on Windy. Click the chart to pin a distance and altitude. **Show on map** centers that point and **Fit route** restores the route overview. The coordinates, terrain and ETA follow the cursor continuously. Forecast readings are labeled with the nearest weather station along the route.

In the expanded view, **3D corridor** requests two additional sets of forecasts, sampled 100 NM by default (choose 10, 25, 50 or 100 NM under **Each side**) left and right of each route station relative to the local course. Use the tilt slider, change the weather layer or click any slice to compare all three at the same route distance and altitude. The marker stays on the centerline. This is a straightened, vertically exaggerated preview. The side profiles use forecast-point elevations and the original route ETAs. They do not represent continuous alternate tracks or account for turns, airspace, extra flight time or fuel. Move waypoints and rerun the analysis to evaluate a deviation.

**Freezing level** plots Open-Meteo’s hourly freezing-height forecast in feet MSL. A dashed segment uses an estimate from the pressure-level temperature profile where the forecast freezing height is missing. The line shows modeled temperature and does not assess icing.

Open **Find departure windows** to scan up to 48 hours at 30- or 60-minute intervals. Enter the earliest departure, the latest acceptable arrival, and, for a round trip, the minimum stay at the destination. The scan reuses the same hourly forecasts for each candidate schedule and applies your existing route, ground speeds, and planning limits. Review the limiting condition for each option, compare pairs in the UTC grid, or open a pair’s cross-sections. The ranking does not use live airspace status.

**FAA airspace** overlays published U.S. Class B, C, and D and special-use airspace, including MOAs and restricted, prohibited, alert, and warning areas. The crossing list shows entry and exit distance and UTC, published altitude limits, and schedule or agency information when supplied. The FAA geometry is intersected with the route segments between forecast samples. Surface and AGL limits are drawn against sampled terrain. Flight levels are shown at nominal pressure altitude. Exclusion records are listed separately for review. Use [FAA SUA status](https://sua.faa.gov/sua/) and [NOTAMs](https://notams.aim.faa.gov/notamSearch/) to check activation and temporary restrictions.

The planner samples the route at waypoints and at intervals of up to 20 NM between them. It requests hourly [Open-Meteo](https://open-meteo.com/en/docs) forecasts around each passage time. Ground speed is held constant for each direction. The chart uses the nearest forecast hour for aloft data. The altitude screen checks both hours bracketing arrival at each sample to account for changing conditions.

Additional centerline elevations from [Open-Meteo / Copernicus DEM GLO-90](https://open-meteo.com/en/docs/elevation-api) are sampled at intervals of approximately 1 NM, coarser on routes over 540 NM. These samples also enter the terrain buffer check for both directions and departure scans. When the elevation service fails, the chart reports that only forecast-point terrain is available. The terrain line interpolates between samples.

The altitude screen checks the entered visibility and sampled terrain buffers, available profile data, modeled clouds and cold cloud conditions. It also flags night, fog, thunderstorms, and heavy or freezing precipitation in the model. When multiple altitudes pass, it ranks them by lowest peak modeled cloud fraction and then least average headwind. It reports options for the whole route and for each waypoint leg. If a leg has no option, inspect its forecast columns for the limiting conditions.

These options are for comparison alongside an aviation weather briefing and current charts. Model visibility and cloud fraction cannot establish ceiling, actual cloud clearance, or VFR legality. Sampled terrain misses obstacles and terrain between sample points. The planner does not check airspace, operating rules, fuel, climb and descent performance, or aircraft limits. For U.S. observations and advisories, see the [Aviation Weather Center](https://aviationweather.gov/).

## Local development

1. Install [Node.js LTS](https://nodejs.org/en/download), open a new terminal, and run `npm ci`.
2. Run `npm start` to watch for changes and serve the plugin locally.
3. Open [Windy developer mode](https://www.windy.com/developer-mode) and load `https://localhost:9999/plugin.js`.

Run `npm run build` to write the plugin bundles and package metadata to `dist/`.

Run `npm test` with Chrome installed to build and exercise the plugin in a simulated Windy sidebar. The browser test uses local map and forecast fixtures. To test a downloaded development bundle, run `node tests/profile.mjs path/to/plugin.js`.

## Architecture

Keep route editing and map interaction in the Windy plugin. Route geometry, terrain sampling and weather calculations live in TypeScript modules without Windy imports. The corridor renderer uses those modules and a canvas. A future standalone 3D terrain viewer can share the same calculations and accept waypoint, time and speed inputs from the plugin. An external service becomes useful if shared forecast caching, saved routes or processing larger areas warrants it. The current preview needs no separate server beyond the plugin host.

In Windows PowerShell, run `npm.cmd ci`, `npm.cmd start`, and `npm.cmd run build` to use npm's Windows command launcher.

The scaffold comes from the [official Windy plugin template](https://github.com/windycom/windy-plugin-template/tree/20e4a4ddb8b4ce15ef2bc4e0f306d6cec2c8aa09).
