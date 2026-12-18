<script lang="ts">
    import { onMount, tick } from 'svelte';
    import bcast from '@windy/broadcast';
    import { map } from '@windy/map';
    import CrossSection from './CrossSection.svelte';
    import DepartureResults from './DepartureResults.svelte';
    import { fetchAirspaces, reverseAirspaces, type AirspaceReport } from './airspace';
    import { duration, rankPairs, scheduleTimes, screenDepartures, type Pair, type ScanLeg, type Timing } from './departureScan';
    import config from './pluginConfig';
    import { loadTerrain } from './terrain';
    import { maxWaypoints, parseGpx, sampleRoute, validPoint, type Point, type Waypoint } from './route';
    import { buildColumns, fetchForecasts, rankedAltitudes, type Column, type Limits } from './weather';

    type Route = ReturnType<typeof sampleRoute>;
    interface Trip {
        label: string;
        route: Route;
        departure: number;
        arrival: number;
        speed: number;
    }
    interface Result extends Trip { columns: Column[]; airspace: AirspaceReport }
    interface ScannedLeg extends ScanLeg { route: Route }
    interface Scan {
        key: string;
        legs: ScannedLeg[];
        outbound: Timing[];
        inbound: Timing[];
        pairs: Pair[];
        airspace: AirspaceReport;
        minimumStay: number;
        limits: Limits;
        altitudes: number[];
    }

    const { title } = config;
    const hour = 3_600_000;
    const utcInput = (time: number) => new Date(time).toISOString().slice(0, 16);
    const utcLabel = (time: number) => new Date(time).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
    let waypoints: Waypoint[] = [];
    let mapLayer: L.LayerGroup | undefined;
    let cursor: L.CircleMarker | undefined;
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
    let pendingMessage = '';
    let pendingKind: 'analysis' | 'scan';
    let plan: { key: string; altitudes: number[]; trips: Result[] } | undefined;
    let activeTrip = 0;
    let scanStartUtc = outboundUtc;
    let scanDeadlineUtc = utcInput(Date.parse(`${outboundUtc}Z`) + 24 * hour);
    let stayMinutes = 90;
    let scanStep = 30;
    let scanError = '';
    let scan: Scan | undefined;
    let resultsPanel: HTMLDivElement;

    $: routeKey = JSON.stringify([waypoints, roundTrip, outboundSpeed, returnSpeed,
        terrainBuffer, visibility, minimumAltitude, maximumAltitude]);
    $: key = JSON.stringify([routeKey, outboundUtc, returnUtc]);
    $: scanKey = JSON.stringify([routeKey, scanStartUtc, scanDeadlineUtc, stayMinutes, scanStep]);
    $: drawRoute(mapLayer, waypoints);

    function markProfile(point: Point | null) {
        if (!point) {
            cursor?.remove();
            cursor = undefined;
            return;
        }
        const { lat, lon } = point;
        const lng = lon + 360 * Math.round((map.getCenter().lng - lon) / 360);
        if (cursor) {
            cursor.setLatLng({ lat, lng });
        } else {
            cursor = new L.CircleMarker({ lat, lng }, { radius: 10, weight: 3, color: '#112332',
                fillColor: '#ffce56', fillOpacity: 1, interactive: false }).addTo(map);
        }
    }

    function locateProfile(point: Point | null, panelTop: number) {
        const container = map.getContainer().getBoundingClientRect();
        const center = map.getCenter().lng;
        const sidebar = resultsPanel.getBoundingClientRect();
        const availableWidth = sidebar.left > container.left + 150 ? sidebar.left - container.left : container.width;
        const availableHeight = Math.min(panelTop - container.top, container.height);
        if (!point && plan) {
            const coordinates = routeCoordinates(plan.trips[activeTrip].route.stations, center);
            const latitudes = coordinates.map(([lat]) => lat);
            const longitudes = coordinates.map(([, lng]) => lng);
            map.fitBounds([
                [Math.min(...latitudes), Math.min(...longitudes)],
                [Math.max(...latitudes), Math.max(...longitudes)],
            ], {
                paddingTopLeft: [40, 45], paddingBottomRight: [
                    Math.max(0, container.width - availableWidth) + 40,
                    Math.max(0, container.height - availableHeight) + 35,
                ], maxZoom: 13, animate: false,
            });
            return;
        }
        if (!point) return;
        const lng = point.lon + 360 * Math.round((center - point.lon) / 360);
        const target = map.latLngToContainerPoint({ lat: point.lat, lng });
        map.panBy([target.x - availableWidth / 2, target.y - availableHeight / 2], { animate: false });
    }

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

    function routeCoordinates(points: Point[], reference: number) {
        const coordinates: L.LatLngTuple[] = [];
        for (const { lat, lon } of points) {
            const last = coordinates.at(-1)?.[1] ?? reference;
            coordinates.push([lat, lon + 360 * Math.round((last - lon) / 360)]);
        }
        return coordinates;
    }

    function drawRoute(layer: L.LayerGroup | undefined, points: Waypoint[]) {
        if (!layer) return;
        layer.clearLayers();
        if (points.length > 1) {
            let path: Point[] = points;
            try {
                path = sampleRoute(points).stations;
            } catch {
                // Keep an editable line while the route is incomplete.
            }
            const coordinates = routeCoordinates(path, map.getCenter().lng);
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

    function trip(label: string, route: Route, time: string, speed: number): Trip {
        const departure = Date.parse(`${time}Z`);
        if (!Number.isFinite(departure)) throw new Error(`Enter the ${label.toLowerCase()} departure in UTC.`);
        if (departure < Date.now() - 60_000) throw new Error(`${label} departure must be in the future.`);
        const arrival = departure + duration(route.nm, speed);
        if (arrival > Date.now() + 6 * 24 * hour) {
            throw new Error(`${label} arrival is outside the six-day forecast planning window.`);
        }
        return { label, route, departure, arrival, speed };
    }

    function readPlanSettings() {
        if (waypoints.length < 2) throw new Error('Add a departure and a destination first.');
        if (!Number.isFinite(outboundSpeed) || outboundSpeed < 40 || outboundSpeed > 300) {
            throw new Error('Enter an outbound ground speed between 40 and 300 kt.');
        }
        if (roundTrip && (!Number.isFinite(returnSpeed) || returnSpeed < 40 || returnSpeed > 300)) {
            throw new Error('Enter a return ground speed between 40 and 300 kt.');
        }
        if (!Number.isFinite(terrainBuffer) || terrainBuffer < 500 || terrainBuffer > 5000
            || !Number.isFinite(visibility) || visibility < 3 || visibility > 20) {
            throw new Error('Set a terrain buffer from 500–5,000 ft and minimum visibility from 3–20 SM.');
        }
        if (!Number.isInteger(minimumAltitude) || !Number.isInteger(maximumAltitude)
            || minimumAltitude < 500 || maximumAltitude > 12500 || maximumAltitude < minimumAltitude
            || minimumAltitude % 500 || maximumAltitude % 500) {
            throw new Error('Use altitudes from 500–12,500 ft MSL in 500 ft increments.');
        }
        const points = waypoints.map((point, index) => ({ ...point, name: point.name.trim() || `Waypoint ${index + 1}` }));
        const altitudes = Array.from({ length: (maximumAltitude - minimumAltitude) / 500 + 1 },
            (_, index) => minimumAltitude + index * 500);
        return { outbound: sampleRoute(points), inbound: roundTrip ? sampleRoute([...points].reverse()) : undefined,
            limits: { terrainBuffer, visibility }, altitudes };
    }

    function loadAirspaces(route: Route, signal: AbortSignal) {
        return fetchAirspaces(route.stations, signal).catch((): AirspaceReport => ({
            spans: [], unavailable: ['Class B/C/D', 'Special-use airspace'],
        }));
    }

    async function analyze() {
        await tick();
        if (pending) return;
        planError = '';
        const request = new AbortController();
        try {
            const settings = readPlanSettings();
            const { altitudes, limits } = settings;
            const outbound = trip('Outbound', settings.outbound, outboundUtc, outboundSpeed);
            const trips = [outbound];
            if (settings.inbound) {
                const inbound = trip('Return', settings.inbound, returnUtc, returnSpeed);
                if (inbound.departure < outbound.arrival) throw new Error('Schedule the return after the estimated outbound arrival.');
                trips.push(inbound);
            }
            const planKey = key;
            pending = request;
            pendingKind = 'analysis';
            adding = false;
            pendingMessage = 'Loading weather and FAA airspace along the route…';
            plan = undefined;
            activeTrip = 0;
            const airspaces = loadAirspaces(outbound.route, request.signal);
            const terrain = loadTerrain(settings.outbound.stations, settings.inbound?.stations, request.signal);
            const weather = Promise.all(trips.map(async flight => {
                const { route, departure, arrival, speed } = flight;
                const forecasts = await fetchForecasts(route.stations, departure, arrival, request.signal);
                await terrain;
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

    async function findDepartureWindows() {
        await tick();
        if (pending) return;
        scanError = '';
        const request = new AbortController();
        try {
            const settings = readPlanSettings();
            const start = Date.parse(`${scanStartUtc}Z`);
            const deadline = Date.parse(`${scanDeadlineUtc}Z`);
            if (!Number.isFinite(start) || start < Date.now() - 60_000) throw new Error('Enter a future earliest departure in UTC.');
            if (!Number.isFinite(deadline) || deadline <= start || deadline > Date.now() + 6 * 24 * hour) {
                throw new Error('Enter an arrival deadline after departure and within the six-day forecast window.');
            }
            if (deadline - start > 48 * hour) throw new Error('Scan a window of up to 48 hours at a time.');
            if (settings.inbound && (!Number.isInteger(stayMinutes) || stayMinutes < 0 || stayMinutes > 1440)) {
                throw new Error('Enter a minimum stay from 0 to 1,440 minutes.');
            }
            const schedule = scheduleTimes(start, deadline, duration(settings.outbound.nm, outboundSpeed),
                settings.inbound ? duration(settings.inbound.nm, returnSpeed) : null, stayMinutes, scanStep);
            if (!schedule.outbound.length || (settings.inbound && !schedule.inbound.length)) {
                throw new Error('No schedule fits the route, minimum stay and arrival deadline.');
            }
            const savedKey = scanKey;
            const { limits, altitudes } = settings;
            const routes = settings.inbound ? [settings.outbound, settings.inbound] : [settings.outbound];
            const speeds = [outboundSpeed, returnSpeed];
            const stations = routes.flatMap(route => route.stations);
            pending = request;
            pendingKind = 'scan';
            pendingMessage = 'Loading hourly weather for the full scan window…';
            scan = undefined;
            const airspaces = loadAirspaces(settings.outbound, request.signal);
            const [forecasts] = await Promise.all([
                fetchForecasts(stations, start, deadline, request.signal),
                loadTerrain(settings.outbound.stations, settings.inbound?.stations, request.signal),
            ]);
            pendingMessage = 'Screening departures and pairing return times…';
            let offset = 0;
            const legs = routes.map((route, index): ScannedLeg => {
                const end = offset + route.stations.length;
                const leg = { route, stations: route.stations, speed: speeds[index], forecasts: forecasts.slice(offset, end) };
                offset = end;
                return leg;
            });
            const outbound = await screenDepartures(legs[0], schedule.outbound, altitudes, limits, request.signal);
            const inbound = legs[1] ? await screenDepartures(legs[1], schedule.inbound, altitudes, limits, request.signal) : [];
            const pairs = rankPairs(outbound, inbound, schedule.minimumStay, Boolean(legs[1]));
            if (!pairs.length) throw new Error('No sampled schedule fits. Widen the window or choose a finer interval.');
            const airspace = await airspaces;
            if (!request.signal.aborted) scan = { key: savedKey, legs, outbound, inbound, pairs,
                minimumStay: schedule.minimumStay, altitudes, limits, airspace };
        } catch (error) {
            if (!request.signal.aborted) scanError = error instanceof Error ? error.message : 'Could not scan departure windows.';
            request.abort();
        } finally {
            pending = undefined;
        }
    }

    async function applyPair(pair: Pair) {
        await tick();
        const result = scan;
        if (!result || result.key !== scanKey || pending) return;
        const times = pair.inbound ? [pair.outbound, pair.inbound] : [pair.outbound];
        adding = false;
        outboundUtc = utcInput(pair.outbound.departure);
        if (pair.inbound) returnUtc = utcInput(pair.inbound.departure);
        activeTrip = 0;
        const trips = result.legs.map((leg, index) => ({ ...times[index], label: index ? 'Return' : 'Outbound',
            route: leg.route, speed: leg.speed, columns: buildColumns(leg.stations, leg.forecasts, times[index].departure,
                leg.speed, result.altitudes, result.limits),
            airspace: index ? reverseAirspaces(result.airspace, leg.route.nm) : result.airspace }));
        planError = '';
        plan = { key: JSON.stringify([routeKey, outboundUtc, returnUtc]), altitudes: result.altitudes, trips };
        await tick();
        resultsPanel?.scrollIntoView({ block: 'start', inline: 'nearest' });
    }
</script>

<div class="plugin__mobile-header">{title}</div>
<section class="plugin__content planner">
    <header class="masthead">
        <button type="button" class="back" aria-label="Back to Windy menu" on:click={() => bcast.emit('rqstOpen', 'menu')}>←</button>
        <div><h2>{title}</h2><p>VFR route weather · v{config.version}</p></div>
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
            {#if pending && pendingKind === 'analysis'}<button type="button" on:click={() => pending?.abort()}>Cancel</button>{/if}
        </div>
        {#if pending && pendingKind === 'analysis'}<p role="status" class="muted">{pendingMessage}</p>{/if}
        {#if planError}<p role="alert" class="alert">{planError}</p>{/if}
    </form>

    <details class="scan-tool">
        <summary>Find departure windows</summary>
        <form on:submit|preventDefault={findDepartureWindows}>
            <fieldset disabled={Boolean(pending)}>
                <legend>Scan schedule (UTC)</legend>
                <div class="limits">
                    <label>Earliest departure<input type="datetime-local" bind:value={scanStartUtc} required /></label>
                    <label>{roundTrip ? 'Latest arrival home' : 'Latest arrival'}<input type="datetime-local" bind:value={scanDeadlineUtc} required /></label>
                    {#if roundTrip}<label>Minimum stay (min)<input type="number" min="0" max="1440" bind:value={stayMinutes} required /></label>{/if}
                    <label>Scan interval
                        <select bind:value={scanStep}><option value={30}>30 minutes</option><option value={60}>60 minutes</option></select>
                    </label>
                </div>
                <p class="muted">Scans up to 48 hours using the route, ground speeds, and planning limits above.</p>
            </fieldset>
            <div class="actions">
                <button type="submit" class="primary" disabled={Boolean(pending) || waypoints.length < 2}>Scan departures</button>
                {#if pending && pendingKind === 'scan'}<button type="button" on:click={() => pending?.abort()}>Cancel</button>{/if}
            </div>
            {#if pending && pendingKind === 'scan'}<p role="status" class="muted">{pendingMessage}</p>{/if}
            {#if scanError}<p role="alert" class="alert">{scanError}</p>{/if}
        </form>
        {#if scan && scan.key === scanKey}
            <DepartureResults outbound={scan.outbound} inbound={scan.inbound} pairs={scan.pairs}
                minimumStay={scan.minimumStay} stepMinutes={scanStep} onApply={applyPair} />
        {:else if scan}
            <p class="muted">The route or scan limits changed. Run a new scan to compare schedules.</p>
        {/if}
    </details>

    {#if plan && plan.key === key}
        <div class="results" bind:this={resultsPanel}>
            <CrossSection columns={plan.trips[activeTrip].columns} legs={plan.trips[activeTrip].route.legs}
                speed={plan.trips[activeTrip].speed} limits={{ terrainBuffer, visibility }}
                altitudes={plan.altitudes} airspace={plan.trips[activeTrip].airspace}
                {markProfile} {locateProfile}>
                <div slot="directions" class="trip-picker" aria-label="Forecast direction">
                    {#each plan.trips as result, index}
                        {@const options = rankedAltitudes(result.columns, plan.altitudes).length}
                        <button type="button" aria-pressed={activeTrip === index} on:click={() => activeTrip = index}>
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
    select { color: inherit; color-scheme: dark; background: #101e28; padding: .42rem .55rem; border: 1px solid #5e7d89; border-radius: 5px; }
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
    .scan-tool { border: 1px solid #486471; border-radius: 7px; padding: .7rem; min-width: 0; }
    .scan-tool > summary { font-weight: 700; }
    .scan-tool form, .scan-tool :global(.departure-results) { margin-top: .7rem; }
    a { color: #a8e5ec; text-decoration: underline; }
    .alert { color: #ffd1a2; }
</style>
