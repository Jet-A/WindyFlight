<script lang="ts">
    import { onMount } from 'svelte';
    import bcast from '@windy/broadcast';
    import { map } from '@windy/map';
    import CrossSection from './CrossSection.svelte';
    import { fetchAirspaces, reverseAirspaces, type AirspaceReport } from './airspace';
    import config from './pluginConfig';
    import { maxWaypoints, parseGpx, sampleRoute, validPoint, type Point, type Waypoint } from './route';
    import { buildColumns, fetchForecasts, rankedAltitudes, type Column } from './weather';

    type Route = ReturnType<typeof sampleRoute>;
    interface Trip {
        label: string;
        route: Route;
        departure: number;
        arrival: number;
        speed: number;
    }
    interface Result extends Trip { columns: Column[]; airspace: AirspaceReport }

    const { title } = config;
    const hour = 3_600_000;
    const utcInput = (time: number) => new Date(time).toISOString().slice(0, 16);
    const utcLabel = (time: number) => new Date(time).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
    let waypoints: Waypoint[] = [];
    let mapLayer: L.LayerGroup | undefined;
    let adding = false;
    let coordinate = '';
    let routeError = '';
    let planError = '';
    let outboundUtc = utcInput(Math.ceil(Date.now() / hour) * hour);
    let returnUtc = utcInput(Date.now() + 24 * hour);
    let roundTrip = true;
    let outboundSpeed = 110;
    let returnSpeed = 110;
    let terrainBuffer = 2000;
    let visibility = 5;
    let minimumAltitude = 1500;
    let maximumAltitude = 11500;
    let pending: AbortController | undefined;
    let plan: { key: string; altitudes: number[]; trips: Result[] } | undefined;
    let activeTrip = 0;
    let selection = 0;

    $: key = JSON.stringify([waypoints, outboundUtc, returnUtc, roundTrip, outboundSpeed, returnSpeed,
        terrainBuffer, visibility, minimumAltitude, maximumAltitude]);
    $: drawRoute(mapLayer, waypoints);

    function addPoint(point: Point) {
        if (!validPoint(point)) {
            routeError = 'Use latitude between −85° and 85° and longitude between −180° and 180°.';
            return;
        }
        if (waypoints.length >= maxWaypoints) {
            routeError = `The route can contain up to ${maxWaypoints} waypoints.`;
            return;
        }
        routeError = '';
        const { lat, lon } = point;
        waypoints = [...waypoints, { lat, lon, name: `Waypoint ${waypoints.length + 1}` }];
    }

    function addCoordinate() {
        const parts = coordinate.trim().split(/\s*,\s*|\s+/);
        if (parts.length !== 2 || parts.some(part => !part)) {
            routeError = 'Enter latitude and longitude, for example 47.45, -122.31.';
            return;
        }
        const point = { lat: Number(parts[0]), lon: Number(parts[1]) };
        addPoint(point);
        if (!routeError) coordinate = '';
    }

    function movePoint(index: number, step: number) {
        const reordered = [...waypoints];
        const target = index + step;
        [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
        waypoints = reordered;
        routeError = '';
    }

    async function importGpx(event: Event) {
        const input = event.currentTarget as HTMLInputElement;
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        try {
            if (file.size > 1_000_000) throw new Error('Choose a GPX file under 1 MB.');
            waypoints = parseGpx(await file.text());
            routeError = '';
        } catch (error) {
            routeError = error instanceof Error ? error.message : 'Could not import this GPX file.';
        }
    }

    function drawRoute(layer: L.LayerGroup | undefined, points: Waypoint[]) {
        if (!layer) return;
        const coordinates: L.LatLngTuple[] = [];
        const append = ({ lat, lon }: Point) => {
            const last = coordinates.at(-1)?.[1] ?? lon;
            coordinates.push([lat, lon + 360 * Math.round((last - lon) / 360)]);
        };
        layer.clearLayers();
        if (points.length > 1) {
            try {
                sampleRoute(points).stations.forEach(append);
            } catch {
                points.forEach(append);
            }
            new L.Polyline(coordinates, { color: '#9edee3', weight: 4, interactive: false }).addTo(layer);
        }
        points.forEach(({ lat, lon }) => {
            new L.CircleMarker([lat, lon], { radius: 6, color: '#143545', fillColor: '#9edee3', fillOpacity: 1,
                weight: 2, interactive: false }).addTo(layer);
        });
    }

    onMount(() => {
        function selectMapPoint({ latlng }: L.LeafletMouseEvent) {
            if (!adding || pending || !latlng) return;
            const { lat, lng } = latlng;
            const lon = ((lng + 180) % 360 + 360) % 360 - 180;
            addPoint({ lat, lon });
        }
        map.on('click', selectMapPoint);
        try {
            mapLayer = new L.LayerGroup().addTo(map);
        } catch (error) {
            console.warn('WindyFlight could not initialize route overlays.', error);
        }
        return () => {
            pending?.abort();
            map.off('click', selectMapPoint);
            mapLayer?.remove();
        };
    });

    function trip(label: string, points: Waypoint[], time: string, speed: number): Trip {
        const departure = Date.parse(`${time}Z`);
        if (!Number.isFinite(departure)) throw new Error(`Enter the ${label.toLowerCase()} departure in UTC.`);
        if (departure < Date.now() - 60_000) throw new Error(`${label} departure must be in the future.`);
        if (!Number.isFinite(speed) || speed < 40 || speed > 300) {
            throw new Error(`Enter a ${label.toLowerCase()} ground speed between 40 and 300 kt.`);
        }
        const route = sampleRoute(points);
        const arrival = departure + route.nm / speed * hour;
        if (arrival > Date.now() + 6 * 24 * hour) {
            throw new Error(`${label} arrival is outside the six-day forecast planning window.`);
        }
        return { label, route, departure, arrival, speed };
    }

    async function analyze() {
        if (pending) return;
        planError = '';
        const request = new AbortController();
        try {
            if (waypoints.length < 2) throw new Error('Add a departure and a destination first.');
            if (!Number.isFinite(terrainBuffer) || terrainBuffer < 500 || terrainBuffer > 5000
                || !Number.isFinite(visibility) || visibility < 3 || visibility > 20) {
                throw new Error('Set a terrain buffer from 500–5,000 ft and minimum visibility from 3–20 SM.');
            }
            if (!Number.isInteger(minimumAltitude) || !Number.isInteger(maximumAltitude)
                || minimumAltitude < 500 || maximumAltitude > 12500 || maximumAltitude < minimumAltitude
                || minimumAltitude % 500 || maximumAltitude % 500) {
                throw new Error('Use altitudes from 500–12,500 ft MSL in 500 ft increments.');
            }
            const routePoints = waypoints.map((point, index) => ({ ...point, name: point.name.trim() || `Waypoint ${index + 1}` }));
            const outbound = trip('Outbound', routePoints, outboundUtc, outboundSpeed);
            const trips = [outbound];
            if (roundTrip) {
                const inbound = trip('Return', [...routePoints].reverse(), returnUtc, returnSpeed);
                if (inbound.departure < outbound.arrival) throw new Error('Schedule the return after the estimated outbound arrival.');
                trips.push(inbound);
            }
            const altitudes = Array.from({ length: (maximumAltitude - minimumAltitude) / 500 + 1 },
                (_, index) => minimumAltitude + index * 500);
            const limits = { terrainBuffer, visibility };
            const planKey = key;
            pending = request;
            plan = undefined;
            activeTrip = 0;
            selection = 0;
            const airspaces = fetchAirspaces(outbound.route.stations, request.signal).catch((): AirspaceReport => ({
                spans: [], unavailable: ['Class B/C/D', 'Special-use airspace'],
            }));
            const weather = Promise.all(trips.map(async flight => {
                const { route, departure, arrival, speed } = flight;
                const forecasts = await fetchForecasts(route.stations, departure, arrival, request.signal);
                return { ...flight, columns: buildColumns(route.stations, forecasts, departure, speed, altitudes, limits) };
            }));
            const [flights, airspace] = await Promise.all([weather, airspaces]);
            const results = flights.map((flight, index) => ({ ...flight,
                airspace: index ? reverseAirspaces(airspace, flight.route.nm) : airspace,
            }));
            if (!request.signal.aborted) plan = { key: planKey, trips: results, altitudes };
        } catch (error) {
            if (!request.signal.aborted) planError = error instanceof Error ? error.message : 'Could not analyze the route.';
            request.abort();
        } finally {
            pending = undefined;
        }
    }
</script>

<div class="plugin__mobile-header">{title}</div>
<section class="plugin__content planner">
    <header class="masthead">
        <button type="button" class="back" aria-label="Back to Windy menu" on:click={() => bcast.emit('rqstOpen', 'menu')}>←</button>
        <div><h2>{title}</h2><p>VFR route weather</p></div>
    </header>

    <form on:submit|preventDefault={analyze}>
        <fieldset disabled={Boolean(pending)}>
            <legend>Route</legend>
            <div class="actions">
                <button type="button" aria-pressed={adding} on:click={() => adding = !adding}>
                    {adding ? 'Finish adding map points' : 'Add waypoints on map'}
                </button>
                <label class="upload">Replace route with GPX<input aria-label="Replace route with GPX" type="file" accept=".gpx,application/gpx+xml" on:change={importGpx} /></label>
            </div>
            {#if adding}
                <p class="muted" role="status">
                    {waypoints.length ? `${waypoints.length} added. Click the map to add the next waypoint.` : 'Click your departure point on the map.'}
                </p>
            {/if}
            <div class="coordinate">
                <input type="text" aria-label="Latitude and longitude" placeholder="Latitude, longitude" bind:value={coordinate}
                    on:keydown={event => { if (event.key === 'Enter') { event.preventDefault(); addCoordinate(); } }} />
                <button type="button" on:click={addCoordinate}>Add</button>
            </div>
            {#if routeError}<p class="alert" role="alert">{routeError}</p>{/if}
            {#if waypoints.length}
                <ol class="waypoints">
                    {#each waypoints as point, index}
                        <li>
                            <div><input type="text" aria-label={`Name of waypoint ${index + 1}`} maxlength="60" bind:value={point.name} />
                                <small>{point.lat.toFixed(4)}, {point.lon.toFixed(4)}</small></div>
                            <button type="button" disabled={index === 0} aria-label={`Move waypoint ${index + 1} up`} on:click={() => movePoint(index, -1)}>↑</button>
                            <button type="button" disabled={index === waypoints.length - 1} aria-label={`Move waypoint ${index + 1} down`} on:click={() => movePoint(index, 1)}>↓</button>
                            <button type="button" aria-label={`Remove waypoint ${index + 1}`} on:click={() => { waypoints = waypoints.filter((_, item) => item !== index); routeError = ''; }}>×</button>
                        </li>
                    {/each}
                </ol>
            {/if}
        </fieldset>

        <fieldset disabled={Boolean(pending)}>
            <legend>Departure schedule</legend>
            <div class="schedule">
                <label>Outbound departure (UTC)<input type="datetime-local" bind:value={outboundUtc} required /></label>
                <label>Ground speed (kt)<input type="number" min="40" max="300" bind:value={outboundSpeed} required /></label>
            </div>
            <label class="checkbox"><input type="checkbox" bind:checked={roundTrip} /> Include return on reversed route</label>
            {#if roundTrip}
                <div class="schedule">
                    <label>Return departure (UTC)<input type="datetime-local" bind:value={returnUtc} required /></label>
                    <label>Ground speed (kt)<input type="number" min="40" max="300" bind:value={returnSpeed} required /></label>
                </div>
            {/if}
            <p class="muted">Times use your entered ground speeds. The forecast winds are shown separately.</p>
        </fieldset>

        <fieldset disabled={Boolean(pending)}>
            <legend>Planning limits</legend>
            <div class="limits">
                <label>Lowest altitude (ft MSL)<input type="number" min="500" max="12500" step="500" bind:value={minimumAltitude} required /></label>
                <label>Highest altitude (ft MSL)<input type="number" min="500" max="12500" step="500" bind:value={maximumAltitude} required /></label>
                <label>Sampled terrain buffer (ft)<input type="number" min="500" max="5000" step="100" bind:value={terrainBuffer} required /></label>
                <label>Minimum visibility (SM)<input type="number" min="3" max="20" step="any" bind:value={visibility} required /></label>
            </div>
        </fieldset>

        <div class="actions">
            <button type="submit" class="primary" disabled={Boolean(pending) || waypoints.length < 2}>Analyze route weather</button>
            {#if pending}<button type="button" on:click={() => pending?.abort()}>Cancel</button>{/if}
        </div>
        {#if pending}<p role="status" class="muted">Loading weather and FAA airspace along the route…</p>{/if}
        {#if planError}<p role="alert" class="alert">{planError}</p>{/if}
    </form>

    {#if plan && plan.key === key}
        <div class="results">
            <CrossSection columns={plan.trips[activeTrip].columns} legs={plan.trips[activeTrip].route.legs}
                altitudes={plan.altitudes} airspace={plan.trips[activeTrip].airspace} bind:selection>
                <div slot="directions" class="trip-picker" aria-label="Forecast direction">
                    {#each plan.trips as result, index}
                        {@const options = rankedAltitudes(result.columns, plan.altitudes).length}
                        <button type="button" aria-pressed={activeTrip === index} on:click={() => { activeTrip = index; selection = 0; }}>
                            <strong>{result.label}</strong><small>{utcLabel(result.departure)} → {utcLabel(result.arrival)}</small>
                            <small>{options ? `${options} ${options === 1 ? 'altitude' : 'altitudes'} to evaluate` : 'No altitude passed screening'}</small>
                        </button>
                    {/each}
                </div>
            </CrossSection>
        </div>
    {:else if plan}
        <p class="muted" role="status">The plan changed. Analyze it again to refresh the forecast.</p>
    {/if}

    <details class="sources">
        <summary>Forecast sources and limitations</summary>
        <p>Model forecasts from <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a>. Estimated weather is sampled at waypoints and about every 20 NM. Cloud shading represents modeled cloud fraction at each altitude, and screening uses the hours around each ETA. Model elevation covers sample points only.</p>
        <p>Use these results for comparison alongside a current aviation briefing, METARs and TAFs, charts, and applicable cruising-altitude rules. The screen cannot determine VFR legality, ceiling or cloud clearance, obstacle or airspace clearance, turbulence, aircraft performance, or a safe go/no-go decision.</p>
        <p><a href="https://aviationweather.gov/" target="_blank" rel="noreferrer">U.S. Aviation Weather Center</a></p>
    </details>
</section>

<style>
    .planner { color: #edf7f7; background: #172733; padding: 1rem; display: grid; gap: 1rem; line-height: 1.4; }
    .masthead, .actions, .coordinate, .checkbox { display: flex; align-items: center; gap: .55rem; }
    .actions { flex-wrap: wrap; }
    .masthead { gap: .75rem; }
    .masthead h2 { margin: 0; font-size: 1.5rem; }
    .masthead p, .muted, small { color: #bacbd7; }
    p { margin: 0; }
    form, fieldset, .results, .sources { display: grid; gap: .65rem; min-width: 0; }
    fieldset { border: 1px solid #486471; border-radius: 7px; padding: .7rem; margin: 0; }
    legend { padding: 0 .35rem; font-weight: 700; }
    label { display: grid; gap: .25rem; min-width: 0; font-size: .88rem; }
    input:not([type=checkbox]) { box-sizing: border-box; width: 100%; min-width: 0; background: #101e28; }
    input:not([type=checkbox]), button, .upload { color: inherit; padding: .42rem .55rem; border: 1px solid #5e7d89; border-radius: 5px; }
    input { color-scheme: dark; }
    input[type=checkbox] { accent-color: #9edee3; }
    button, .upload { background: #253d4b; cursor: pointer; }
    button:disabled { cursor: default; opacity: .46; }
    button[aria-pressed=true], .primary { background: #9edee3; color: #142a33; border-color: #9edee3; }
    button:focus-visible, input:focus-visible, .upload:focus-within { outline: 2px solid #ffd78c; outline-offset: 2px; }
    .upload { position: relative; overflow: hidden; }
    .upload input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
    .waypoints { display: grid; gap: .45rem; margin: .1rem 0; padding-left: 1.2rem; }
    .waypoints li { display: flex; gap: .25rem; align-items: start; }
    .waypoints li > div { flex: 1; min-width: 0; }
    small { font-size: .78rem; }
    .schedule { display: grid; gap: .5rem; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); }
    .limits { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .55rem; }
    .trip-picker { display: flex; flex-wrap: wrap; gap: .4rem; }
    .trip-picker button { text-align: left; flex: 1; min-width: 10rem; }
    .trip-picker small { display: block; color: inherit; }
    .muted, .sources { font-size: .86rem; }
    .sources p { margin-top: .55rem; }
    summary { cursor: pointer; }
    a { color: #a8e5ec; text-decoration: underline; }
    .alert { color: #ffd1a2; }
</style>
