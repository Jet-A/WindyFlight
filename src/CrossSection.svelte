<script lang="ts">
    import { onDestroy, tick } from 'svelte';
    import { routePosition, type Leg, type Point } from './route';
    import { elevationAt, terrainProfile } from './terrain';
    import { airspaceKinds, type AirspaceKind, type AirspaceReport, type AirspaceSpan } from './airspace';
    import { interpolateProfile, rankedAltitudes, type Column, type Limits } from './weather';
    import { loadCorridor, paintCorridor, projection, weatherPlanes, type Corridor } from './corridor';
    import { cloudMarkers, type CloudMarker, flagColor, freezingColor, missingColor, paintProfile, plotBounds, stationAt, terrainColor, utcTime,
        weatherViews, type WeatherView } from './crossSection';

    export let columns: Column[];
    export let speed: number;
    export let limits: Limits;
    export let legs: Leg[];
    export let altitudes: number[];
    export let airspace: AirspaceReport;
    let selection = 0;
    export let markProfile: (position: Point | null) => void;
    export let locateProfile: (position: Point | null, panelTop: number) => void;

    const ft = (value: number) => Math.round(value).toLocaleString();
    const wind = (value: number) => Math.abs(Math.round(value)) < 1 ? 'Calm along track'
        : `${Math.abs(Math.round(value))} kt ${value > 0 ? 'headwind' : 'tailwind'}`;
    const views: WeatherView[] = ['cloud', 'temperature', 'headwind'];
    let view: WeatherView = 'cloud';
    let ceiling = 15000;
    let chart: HTMLCanvasElement;
    let width = 0;
    let height = 0;
    let selectedAltitude: number | null = null;
    let dock: HTMLDivElement;
    let content: HTMLElement;
    let expandButton: HTMLButtonElement;
    let expanded = false;
    let fullHeight = false;
    let preview = false;
    let cameraAngle = 24;
    let distance = 100;
    let corridor: Corridor | undefined;
    let corridorError = '';
    let request: AbortController | undefined;
    let cursorNM = 0;
    let pinned = false;
    let animationFrame = 0;
    const bands = ['lowCloud', 'midCloud', 'highCloud', 'visibility'] as const;
    type Band = typeof bands[number];
    const names = { lowCloud: 'Low', midCloud: 'Middle', highCloud: 'High', visibility: 'Vis' };
    let enabled: Record<Band, boolean> = { lowCloud: true, midCloud: true, highCloud: true, visibility: false };
    let showBase = true;
    let showProxy = true;
    $: markers = (Object.keys(cloudMarkers) as CloudMarker[]).filter(key => key === 'base' ? showBase : showProxy);

    function bandValue(key: Band, value: number | null) {
        if (value === null) return '—';
        return key === 'visibility' ? value.toFixed(1) + ' SM' : Math.round(value) + '%';
    }

    function levelText(sample: Column, key: CloudMarker) {
        const altitude = sample[key];
        return altitude === null || sample.terrain === null ? '—' : ft(altitude - sample.terrain) + ' ft AGL';
    }

    let showFreezing = true;
    let showAirspace = true;
    let airspaceFilter = 'all';
    let selectedAirspace = '';
    let probe: number | undefined;

    $: resetCursor(columns);
    $: station = columns[selection] ?? columns[0];
    $: end = columns[columns.length - 1];
    $: terrain = terrainProfile(columns);
    $: ground = elevationAt(terrain, cursorNM);
    $: position = routePosition(columns, cursorNM);
    $: markProfile(position);
    $: cursorTime = utcTime(columns[0].eta + cursorNM / end.nm * (end.eta - columns[0].eta));
    $: ranked = rankedAltitudes(columns, altitudes);
    $: flags = [...new Set(columns.flatMap(column => column.flags))];
    $: verticalGaps = columns.some(column => column.cells.some(cell => cell.issue === 'Missing vertical data'));
    $: altitudeIssues = [...new Set(columns.flatMap(column => column.cells.map(cell => cell.issue)))].filter(Boolean);
    $: waypoints = columns.flatMap((column, index) => column.waypoint && column.nm !== columns[index - 1]?.nm
        ? [{ column, index }] : []);
    $: comparison = selectedAltitude !== null && ranked.some(option => option.altitude === selectedAltitude)
        ? selectedAltitude : null;
    $: visibleAirspaces = showAirspace ? airspace.spans.filter(span => airspaceFilter === 'all'
        || (airspaceFilter === 'class' ? ['B', 'C', 'D'].includes(span.kind) : !['B', 'C', 'D'].includes(span.kind))) : [];
    $: visibleKinds = [...new Set(visibleAirspaces.filter(span => !span.exclusion).map(span => span.kind))] as AirspaceKind[];
    $: stationAirspaces = [...new Set(visibleAirspaces.filter(span => cursorNM >= span.entry && cursorNM <= span.exit)
        .map(span => span.name))];
    $: probeBelowTerrain = probe !== undefined && ground !== null && probe <= ground;
    $: reading = probe !== undefined && Number.isFinite(probe) && probe >= 0 && probe <= 18000 && !probeBelowTerrain
        ? interpolateProfile(station.profile, probe) : null;
    $: updateCorridor(preview, columns, speed, limits, distance);
    $: camera = projection(width, height, cameraAngle, distance);
    $: textures = corridor && width && height ? weatherPlanes(corridor, width, height, view, ceiling, showFreezing, markers) : null;
    $: if (chart && width && height) {
        if (textures) paintCorridor(chart, width, height, textures, camera, end.nm, cursorNM, ceiling, probe);
        else paintProfile(chart, width, height, columns, view, cursorNM, ceiling, comparison, showFreezing, probe,
            visibleAirspaces, selectedAirspace, markers);
    }

    async function updateCorridor(enabled: boolean, route: Column[], groundSpeed: number, thresholds: Limits, offset: number) {
        request?.abort();
        corridor = undefined;
        corridorError = '';
        if (!enabled) return;
        const controller = new AbortController();
        request = controller;
        try {
            const data = await loadCorridor(route, groundSpeed, thresholds, offset,
                AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]));
            if (!controller.signal.aborted) corridor = data;
        } catch (error) {
            if (!controller.signal.aborted) corridorError = error instanceof Error ? error.message : 'Could not load side forecasts.';
        }
    }

    function resetCursor(route: Column[]) {
        cancelAnimationFrame(animationFrame);
        cursorNM = route[0].nm;
        selection = 0;
        pinned = false;
        selectedAirspace = '';
    }

    function measure(node: HTMLCanvasElement) {
        const observer = new ResizeObserver(() => {
            width = node.clientWidth;
            height = node.clientHeight;
        });
        observer.observe(node);
        return { destroy: () => observer.disconnect() };
    }

    async function toggleExpanded() {
        if (expanded) {
            preview = false;
            dock.append(content);
            dock.style.height = '';
            fullHeight = false;
        } else {
            dock.style.height = `${dock.offsetHeight}px`;
            document.body.append(content);
            content.scrollTop = 0;
        }
        expanded = !expanded;
        await tick();
        expandButton.focus({ preventScroll: true });
        if (expanded) locateProfile(null, content.getBoundingClientRect().top);
        else expandButton.scrollIntoView({ block: 'nearest' });
    }

    async function showMap(point: Point | null) {
        fullHeight = false;
        await tick();
        locateProfile(point, expanded ? content.getBoundingClientRect().top : window.innerHeight);
    }

    function closeOnEscape(event: KeyboardEvent) {
        if (!expanded || event.key !== 'Escape') return;
        event.stopPropagation();
        event.preventDefault();
        toggleExpanded();
    }

    onDestroy(() => {
        request?.abort();
        cancelAnimationFrame(animationFrame);
        if (expanded) content.remove();
        markProfile(null);
    });

    function inspectDistance(nm: number) {
        cursorNM = Math.max(0, Math.min(nm, end.nm));
        selection = stationAt(columns, cursorNM / end.nm);
    }

    function chartPoint(event: MouseEvent) {
        const rect = chart.getBoundingClientRect();
        let { left, right, top, bottom } = plotBounds(rect.width, rect.height);
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        if (textures) {
            const plane = camera.planes.find(p => y >= p.y && y <= p.y + camera.rise);
            if (!plane) return;
            left = plane.x;
            right = left + camera.run;
            top = plane.y;
            bottom = top + camera.rise;
        }
        if (x < left || x > right) return;
        return { nm: (x - left) * end.nm / (right - left),
            altitude: y >= top && y <= bottom ? Math.round((bottom - y) / (bottom - top) * ceiling / 100) * 100 : undefined };
    }

    function followPointer(event: PointerEvent) {
        if (pinned || event.pointerType === 'touch') return;
        const point = chartPoint(event);
        if (!point) return;
        cancelAnimationFrame(animationFrame);
        animationFrame = requestAnimationFrame(() => inspectDistance(point.nm));
    }

    function inspectChart(event: MouseEvent) {
        const point = chartPoint(event);
        if (!point) return;
        cancelAnimationFrame(animationFrame);
        inspectDistance(point.nm);
        pinned = true;
        if (point.altitude !== undefined) probe = point.altitude;
    }

    function selectAirspace(span: AirspaceSpan) {
        selectedAirspace = selectedAirspace === span.id ? '' : span.id;
        if (selectedAirspace) inspectDistance((span.entry + span.exit) / 2);
    }

    function etaAt(nm: number) {
        return utcTime(columns[0].eta + nm / end.nm * (end.eta - columns[0].eta));
    }
</script>

<svelte:window on:keydown|capture={closeOnEscape} />
<div bind:this={dock} class="cross-section-dock">
<section bind:this={content} class="wf-profile" class:wf-wide={expanded} class:wf-full={fullHeight}>
    <header>
        <div class="chart-title">
            <h3 id="windyflight-cross-section-heading">{corridor ? '3D corridor preview' : 'Weather cross-section'}</h3>
            <span>{end.nm.toFixed(end.nm < 10 ? 1 : 0)} NM · {utcTime(columns[0].eta)}–{utcTime(end.eta)}</span>
        </div>
        <div class="view-switch">
            {#if expanded}
                <button type="button" aria-pressed={preview} on:click={() => {
                    preview = !preview;
                    if (preview && probe == null) probe = Math.min(6500, ceiling);
                }}>{preview ? '2D profile' : '3D corridor'}</button>
                <button type="button" on:click={() => fullHeight = !fullHeight}>{fullHeight ? 'Split with map' : 'Full height'}</button>
            {/if}
            <button type="button" class="wf-resize" bind:this={expandButton} on:click|stopPropagation={toggleExpanded}>
                {expanded ? 'Return to planner' : 'Expand chart'}
            </button>
        </div>
    </header>
    <slot name="directions" />
    <div class="chart-controls">
        <div class="view-switch" aria-label="Weather layer">
            {#each views as layer}
                <button type="button" aria-pressed={view === layer} on:click={() => view = layer}>{weatherViews[layer].name}</button>
            {/each}
        </div>
        <label class="scale">Vertical scale
            <select bind:value={ceiling}>
                <option value={6000}>6,000 ft</option><option value={9000}>9,000 ft</option>
                <option value={15000}>15,000 ft</option><option value={18000}>18,000 ft</option>
            </select>
        </label>
        <div class="overlay-options">
            <label class="overlays"><input type="checkbox" bind:checked={showFreezing} /> Freezing level</label>
            {#if preview}
                <label class="scale">Each side
                    <select bind:value={distance}>
                        {#each [10, 25, 50, 100] as nm}<option value={nm}>{nm} NM</option>{/each}
                    </select>
                </label>
            {/if}
            {#if corridor}
                <label class="overlays">Tilt <input type="range" min="10" max="50" bind:value={cameraAngle} /></label>
            {:else}
                <label class="overlays"><input type="checkbox" bind:checked={showAirspace} /> FAA airspace</label>
            {/if}
        </div>
        {#if !corridor && showAirspace && airspace.spans.length}
            <label class="scale">Airspace types
                <select bind:value={airspaceFilter}>
                    <option value="all">All shown types</option><option value="class">Class B, C and D</option>
                    <option value="special">Special-use airspace</option>
                </select>
            </label>
        {/if}
    </div>
    {#if preview && !corridor}
        {#if corridorError}
            <p class="alert" role="alert">Showing the 2D route. {corridorError}
                <button type="button" on:click={() => updateCorridor(true, columns, speed, limits, distance)}>Retry</button></p>
        {:else}
            <p class="muted" role="status">Loading forecasts {distance} NM either side of the route…</p>
        {/if}
    {:else if corridor}
        <p class="muted">Straightened route · exaggerated spacing · centerline ETAs. Each side samples {distance} NM across track.
            Airspace and altitude screening apply only to the 2D route. Deviations require a new analysis.</p>
    {/if}
    <div class="position-bar">
        <strong>{cursorNM.toFixed(1)} NM · {cursorTime}</strong>
        <span>{position.lat.toFixed(4)}, {position.lon.toFixed(4)}</span>
        <span>Terrain {ground === null ? 'unavailable' : `${ft(ground)} ft MSL`}</span>
        <button type="button" on:click={() => showMap(position)}>Show on map</button>
        <button type="button" on:click={() => showMap(null)}>Fit route</button>
        {#if pinned}<button type="button" on:click={() => pinned = false}>Resume hover</button>{/if}
    </div>
    <div class="plot">
        <button type="button" class="chart-target" tabindex="-1" on:click={inspectChart} on:pointermove={followPointer}
            aria-label={`${weatherViews[view].name} cross-section. Use the distance and altitude fields for keyboard navigation.`}>
            <canvas bind:this={chart} use:measure aria-hidden="true"></canvas>
        </button>
    </div>
    <label class="distance-control">Route distance
        <input type="range" min="0" max={end.nm} step="any" value={cursorNM}
            aria-valuetext={`${cursorNM.toFixed(1)} NM`} on:input={event => inspectDistance(event.currentTarget.valueAsNumber)} />
    </label>
    <details class="layer-settings">
        <summary>Cloud layers &amp; route details</summary>
        <div class="overlay-options">
            <label class="overlays"><input type="checkbox" bind:checked={showBase} /> Cloud base estimate</label>
            <label class="overlays"><input type="checkbox" bind:checked={showProxy} /> Ceiling proxy</label>
            {#each bands as key}
                <label class="overlays"><input type="checkbox" bind:checked={enabled[key]} />
                    {key === 'visibility' ? 'Visibility' : names[key] + ' clouds'}</label>
            {/each}
        </div>
        <p class="muted">Dots mark the first sampled level with ≥15% modeled cloud. Squares mark ≥62.5%.
            Actual bases can be lower. These are not reported ceilings. A dash means no qualifying sample or missing data.
            The plot uses MSL. Heights below use local forecast terrain.</p>
    </details>
    <div class="layer-readout">
        <strong>Route · {station.nm.toFixed(1)} NM</strong>
        {#if showBase}<span style:color={cloudMarkers.base}>● Base est. {levelText(station, 'base')}</span>{/if}
        {#if showProxy}<span style:color={cloudMarkers.ceilingProxy}>■ Ceiling proxy {levelText(station, 'ceilingProxy')}</span>{/if}
        {#each bands as key}
            {#if enabled[key]}<span>{names[key]} {bandValue(key, station[key])}</span>{/if}
        {/each}
    </div>
    {#if !corridor}
        <div class="route-bands">
            {#each bands as key}
                {#if enabled[key]}
                    <div class="band">
                        <span>{names[key]}</span>
                        {#each columns as sample, i}
                            {@const start = i ? (columns[i-1].nm + sample.nm)/2 : 0}
                            {@const stop = columns[i+1] ? (columns[i+1].nm + sample.nm)/2 : end.nm}
                            {@const value = sample[key]}
                            {@const amount = value === null ? 0 : key === 'visibility' ? Math.min(100, value * 10) : value}
                            <button type="button" tabindex="-1" title={names[key] + ' · ' + sample.nm.toFixed(1) + ' NM · ' + bandValue(key, value)}
                                style:width={(stop-start)/end.nm*100 + '%'} class:missing={value === null}
                                style:background-color={value === null ? missingColor : 'hsl(205 42% ' + (20 + amount*.75) + '%)'}
                                style:color={amount > 50 ? '#102332' : '#f3fbff'}
                                on:click={() => { inspectDistance(sample.nm); pinned = true; }}>
                                {(stop-start)/end.nm*(width-68) > 56 ? bandValue(key, value) : ''}
                            </button>
                        {/each}
                        <b style:left={cursorNM/end.nm*100 + '%'}></b>
                    </div>
                {/if}
            {/each}
        </div>
    {/if}
    <div class="chart-probe" aria-label="Weather at selected altitude">
        <label>Inspect altitude (ft MSL)<input type="number" min="0" max="18000" step="100" placeholder="Click chart or enter altitude" bind:value={probe}
            on:change={() => { if (probe !== undefined && probe > ceiling && probe <= 18000) ceiling = probe <= 9000 ? 9000 : probe <= 15000 ? 15000 : 18000; }} /></label>
        {#if corridor && probe != null && probe >= 0 && probe <= 18000}
            {#each corridor as track, index}
                {@const sample = track[selection]}
                {@const values = interpolateProfile(sample.profile, probe)}
                <div class="probe-reading">
                    <strong>{camera.planes[index].name} · {sample.nm.toFixed(1)} NM</strong>
                    {#if sample.terrain === null}
                        <span class="alert">Terrain unavailable</span>
                    {:else if (index === 1 && probeBelowTerrain) || probe <= sample.terrain}
                        <span class="alert">At or below sampled terrain</span>
                    {:else}
                        <span>{values.cloud === null ? 'Cloud unavailable' : `${Math.round(values.cloud)}% cloud`} ·
                            {values.temperature === null ? 'Temp unavailable' : `${values.temperature.toFixed(1)}°C`} ·
                            {values.headwind === null ? 'Wind unavailable' : wind(values.headwind)}</span>
                    {/if}
                    {#if showBase}<span>Base est. {levelText(sample, 'base')}</span>{/if}
                    {#if showProxy}<span>Ceiling proxy {levelText(sample, 'ceilingProxy')}</span>{/if}
                    {#if sample.flags.length}<span class="alert">{sample.flags.join(' · ')}</span>{/if}
                </div>
            {/each}
        {:else if reading}
            <div class="probe-reading" aria-live="polite">
                <strong>Nearest forecast · {station.nm.toFixed(1)} NM · {utcTime(station.eta)}</strong>
                <span>{reading.cloud === null ? 'Cloud unavailable' : `${Math.round(reading.cloud)}% cloud`} ·
                    {reading.temperature === null ? 'Temperature unavailable' : `${reading.temperature.toFixed(1)}°C`} ·
                    {reading.headwind === null ? 'Wind unavailable' : wind(reading.headwind)}</span>
            </div>
        {:else if probeBelowTerrain}
            <span class="alert">At or below sampled terrain at {cursorNM.toFixed(1)} NM.</span>
        {/if}
    </div>
    <div class="cross-section-key" aria-label="Cross-section legend">
        {#each weatherViews[view].legend as label, index}
            <span><i style:background={weatherViews[view].colors[index]}></i>{label}</span>
        {/each}
        <span><i style:background={terrainColor}></i>Sampled terrain</span>
        <span><i class="missing" style:background-color={missingColor}></i>No model coverage</span>
        {#if !corridor}<span><i style:background={flagColor}></i>Surface or daylight flag</span>{/if}
        {#if showFreezing}<span><i style:background={freezingColor}></i>Freezing level (0°C)</span>{/if}
        {#each corridor ? [] : visibleKinds as kind}
            <span><i class="airspace-swatch" style:--airspace-color={airspaceKinds[kind].color}></i>{airspaceKinds[kind].label}</span>
        {/each}
        {#if !corridor && comparison !== null}<span class="comparison">Dashed line · {ft(comparison)} ft MSL</span>{/if}
    </div>
    <p class="muted">Hover to follow the route. Click to pin a location and altitude. Weather between model levels is interpolated.
        {#if terrain.length > columns.length}
            {terrain.length} terrain samples from <a href="https://open-meteo.com/en/docs/elevation-api" target="_blank" rel="noreferrer">Open-Meteo / Copernicus DEM</a>.
        {:else}Terrain uses forecast locations only.{/if}
        {#if showFreezing}Dashed freezing segments use pressure-level estimates where the forecast freezing height is unavailable.{/if}</p>
    {#if showAirspace && !corridor}
        <details class="airspace-details" open={visibleAirspaces.length > 0}>
            <summary>Published U.S. airspace crossings ({visibleAirspaces.length})</summary>
            <p class="muted">AGL limits use sampled terrain. Flight levels are plotted at nominal pressure altitude with dashed boundaries. FAA exclusions are listed for review and are not subtracted from charted volumes.</p>
            <p class="muted">Verify current charts, <a href="https://sua.faa.gov/sua/" target="_blank" rel="noreferrer">FAA SUA status</a>, and <a href="https://notams.aim.faa.gov/notamSearch/" target="_blank" rel="noreferrer">NOTAMs and TFRs</a>. Published hours do not establish live activation or clearance.</p>
            {#if airspace.unavailable.length}<p class="alert">Unavailable · {airspace.unavailable.join(' · ')}</p>{/if}
            {#if !visibleAirspaces.length}<p class="muted">No crossings returned in the selected FAA layers. Coverage is limited to the published U.S. datasets.</p>{/if}
            {#if visibleAirspaces.length}
                <ul class="airspace-list">
                    {#each visibleAirspaces as span (span.id)}
                        <li>
                            <button class="airspace-name" type="button" aria-pressed={selectedAirspace === span.id}
                                on:click={() => selectAirspace(span)}>
                                <i class="airspace-swatch" style:--airspace-color={airspaceKinds[span.kind].color}></i>
                                {span.name} · {airspaceKinds[span.kind].label}{span.exclusion ? ' exclusion record' : ''}
                            </button>
                            <span>{span.floor.text} to {span.ceiling.text} · {span.entry.toFixed(1)}–{span.exit.toFixed(1)} NM · {etaAt(span.entry)}–{etaAt(span.exit)}</span>
                            {#if span.schedule || span.agency}<small>{span.schedule}{span.schedule && span.agency ? ' · ' : ''}{span.agency}</small>{/if}
                            {#if span.notes}<small>{span.notes}</small>{/if}
                        </li>
                    {/each}
                </ul>
            {/if}
        </details>
    {/if}
    <ol class="fixes" aria-label="Waypoint passage times">
        {#each waypoints as { column }, label}
            <li><button type="button" aria-pressed={cursorNM === column.nm} on:click={() => inspectDistance(column.nm)}>
                <span class="fix-number">{label + 1}</span><strong>{column.waypoint}</strong><span>{utcTime(column.eta)}</span>
            </button></li>
        {/each}
    </ol>

    <div class="inspection">
        <strong>Nearest forecast · {station.waypoint ? `${station.waypoint} · ` : ''}{station.nm.toFixed(1)} NM · {utcTime(station.eta)}</strong>
        <p>Sampled elevation {station.terrain === null ? 'unavailable' : `${ft(station.terrain)} ft MSL`} ·
            visibility {station.visibility === null ? 'unavailable' : `${station.visibility.toFixed(1)} SM`} ·
            low cloud cover {station.lowCloud === null ? 'unavailable' : `${Math.round(station.lowCloud)}%`}</p>
        {#if station.flags.length}<p class="alert">{station.flags.join(' · ')}</p>{/if}
        {#if showFreezing}
            <p>{station.freezingLevel === null ? 'Freezing level unavailable.'
                : `Freezing level ${ft(station.freezingLevel)} ft MSL${station.freezingEstimated ? ' (pressure-level estimate)' : ''}${station.terrain !== null && station.freezingLevel < station.terrain ? ' · below sampled terrain' : ''}.`}</p>
        {/if}
        {#if stationAirspaces.length}<p>Airspace at this distance · {stationAirspaces.join(' · ')}</p>{/if}
        <details>
            <summary>Weather at cruise altitudes</summary>
            <table aria-label="Selected forecast column">
                <thead><tr><th>ft MSL</th><th>Cloud</th><th>Temp.</th><th>Wind and screening</th></tr></thead>
                <tbody>
                    {#each station.cells as cell, index}
                        <tr><th scope="row">{ft(altitudes[index])}</th>
                            <td>{cell.cloud === null ? '—' : `${Math.round(cell.cloud)}%`}</td>
                            <td>{cell.temperature === null ? '—' : `${Math.round(cell.temperature)}°C`}</td>
                            <td>{cell.headwind === null ? '—' : wind(cell.headwind)}
                                {#if cell.issue}<small>{cell.issue}</small>{/if}</td></tr>
                    {/each}
                </tbody>
            </table>
        </details>
    </div>

    <h3>Cruise altitudes to evaluate</h3>
    <p class="muted">Airspace is displayed for review. It is not part of the altitude screening.</p>
    {#if ranked.length}
        <p class="muted">Whole-route options ranked by lowest peak cloud fraction, then less headwind.</p>
        <ul class="ranked">
            {#each ranked.slice(0, 3) as option}
                <li><button type="button" aria-pressed={comparison === option.altitude} on:click={() => {
                    preview = false;
                    selectedAltitude = comparison === option.altitude ? null : option.altitude;
                    if (option.altitude > ceiling) ceiling = 15000;
                }}>{ft(option.altitude)} ft MSL</button> · {Math.round(option.worstCloud)}% peak modeled cloud · {wind(option.headwind)}</li>
            {/each}
        </ul>
    {:else}
        <p class="alert">No altitude passed the screen for the full route.</p>
        {#if altitudeIssues.length}<p class="muted">Altitude constraints along the route · {altitudeIssues.join(' · ')}</p>{/if}
    {/if}
    {#if flags.length}<p class="alert">Route flags · {flags.join(' · ')}</p>{/if}
    {#if verticalGaps}<p class="muted">Some levels lack a usable model profile. Those levels are excluded where data is missing.</p>{/if}
    {#if legs.length > 1}
        <details>
            <summary>Options by waypoint leg</summary>
            <ul class="ranked">
                {#each legs as leg}
                    {@const best = rankedAltitudes(columns.slice(leg.start, leg.end), altitudes)[0]}
                    <li><strong>{leg.from} → {leg.to}</strong> · {best ? `${ft(best.altitude)} ft MSL` : 'No option passed'}</li>
                {/each}
            </ul>
            <p class="muted">Leg options do not account for climb or descent between altitudes.</p>
        </details>
    {/if}
</section>
</div>

<style>
    .cross-section-dock { min-width: 0; }
    .wf-profile { display: grid; gap: .7rem; min-width: 0; grid-template-columns: minmax(0, 1fr); }
    .wf-profile.wf-wide {
        position: fixed; inset: auto 1vw 1vh; z-index: 2147483647; box-sizing: border-box;
        width: 98vw; height: 62vh; max-width: none; max-height: none; margin: 0;
        border: 1px solid #577585; border-radius: 12px; padding: 0 1rem 1rem;
        overflow: auto; overscroll-behavior: contain; background: #172733; color: #edf7f7;
        box-shadow: 0 -4px 22px #07131e55; color-scheme: dark; pointer-events: auto;
        font: 14px/1.4 system-ui, sans-serif; gap: .45rem;
        grid-auto-rows: max-content; align-content: start;
    }
    .wf-profile.wf-full { height: 98vh; }
    header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .4rem; }
    .wf-wide header { position: sticky; top: 0; z-index: 1; background: #172733; padding-block: .45rem; }
    .chart-title { display: flex; flex-wrap: wrap; align-items: baseline; gap: .2rem .65rem; }
    .wf-resize { font-weight: 650; background: #9edee3; color: #142a33; }
    .position-bar, .distance-control { display: flex; align-items: center; gap: .4rem .85rem; font-variant-numeric: tabular-nums; font-size: .88em; }
    .position-bar { flex-wrap: wrap; }
    .position-bar strong { color: #ffce56; }
    .layer-readout { display: flex; flex-wrap: wrap; gap: .25rem .85rem; font-size: .88em; }
    .layer-settings .overlay-options { margin: .5rem 0; }
    .route-bands { margin: 0 15px 0 55px; }
    .band { display: flex; position: relative; margin-bottom: 2px; }
    .band span { position: absolute; right: 100%; padding-right: 6px; font-size: 11px; }
    .band button { padding: 0; border: none; border-radius: 0; min-width: 0; height: 17px; font: 11px system-ui; overflow: hidden; }
    .band b { position: absolute; height: 100%; width: 2px; background: #ffce56; pointer-events: none; }
    .distance-control input { flex: 1; }
    .muted a { color: #a8e5ec; text-decoration: underline; }
    h3, p { margin: 0; }
    .muted, header span, small { color: #bacbd7; font-size: .88em; }
    .chart-controls { display: flex; justify-content: space-between; align-items: end; flex-wrap: wrap; gap: .5rem; }
    .view-switch { display: flex; flex-wrap: wrap; gap: .25rem; }
    button, select, input[type=number] { color: #ecf6fa; background: #213b4b; padding: .35rem .5rem; border: 1px solid #577888; border-radius: 5px; }
    button { cursor: pointer; }
    button[aria-pressed=true] { background: #a6d9e8; color: #122a38; }
    button:focus-visible, select:focus-visible, input:focus-visible { outline: 2px solid #fae38e; outline-offset: 2px; }
    .scale, .overlays { display: flex; flex-wrap: wrap; align-items: center; gap: .35rem; font-size: .81rem; }
    .overlay-options { display: flex; flex-wrap: wrap; gap: .4rem .75rem; }
    .overlays input { width: auto; }
    .overlays input[type=range] { width: 6rem; }
    .chart-probe { display: flex; flex-wrap: wrap; align-items: end; gap: .4rem 1rem; padding: .55rem; background: #1e3543; border-radius: 5px; font-size: .84rem; }
    .chart-probe label, .probe-reading { display: grid; gap: .15rem; }
    .chart-probe input { width: min(100%, 12rem); box-sizing: border-box; }
    .plot { min-width: 0; overflow: hidden; border: 1px solid #577585; border-radius: 7px; }
    .chart-target { display: block; width: 100%; padding: 0; border: 0; background: #112332; cursor: crosshair; }
    canvas { display: block; width: 100%; height: clamp(260px, 42vh, 390px); }
    .wf-wide canvas { height: max(255px, calc(62vh - 240px)); }
    .wf-full canvas { height: max(300px, calc(98vh - 280px)); }
    .wf-wide .view-switch, .wf-wide .chart-controls { align-items: center; }
    @media (min-width: 1000px) {
        .wf-wide { grid-template-columns: minmax(0, 1fr) auto; }
        .wf-wide > * { grid-column: 1 / -1; }
        .wf-wide .chart-controls { grid-column: 1; grid-row: 2; justify-content: start; gap: .8rem; }
        .wf-wide > :global(.trip-picker) { grid-column: 2; grid-row: 2; flex-wrap: nowrap; }
        .wf-wide > :global(.trip-picker button) { min-width: 0; }
        .wf-wide > :global(.trip-picker small) { display: none; }
    }
    .missing { background-image: repeating-linear-gradient(135deg, transparent 0 3px, #5a7385 3px 4px); }
    .cross-section-key { display: flex; flex-wrap: wrap; gap: .35rem .7rem; padding: .55rem .6rem; background: #112332; color: #e1edf6; border: 1px solid #577585; border-radius: 5px; font-size: .78rem; }
    .cross-section-key span { display: inline-flex; align-items: center; gap: .3rem; }
    .comparison { color: #fae38e; }
    i { width: .8rem; height: .65rem; border: 1px solid #607985; display: inline-block; }
    .airspace-swatch { background: color-mix(in srgb, var(--airspace-color) 22%, transparent); border-color: var(--airspace-color); flex: none; }
    .airspace-details { padding: .65rem; border: 1px solid #577585; border-radius: 5px; }
    .airspace-details p { margin-top: .35rem; }
    .airspace-details a { color: #a8e5ec; text-decoration: underline; }
    .airspace-list { display: grid; gap: .45rem; max-height: 15rem; overflow: auto; padding: 0; margin: .55rem 0 0; list-style: none; }
    .airspace-list li { display: grid; gap: .15rem; padding: .3rem 0; font-size: .82rem; margin: 0; }
    .airspace-name { display: flex; align-items: center; gap: .35rem; text-align: left; }
    .fixes { display: flex; flex-wrap: wrap; gap: .35rem; padding: 0; margin: 0; list-style: none; }
    .fixes li { max-width: 100%; margin: 0; }
    .fixes button { display: flex; flex-wrap: wrap; align-items: center; gap: .35rem; overflow-wrap: anywhere; }
    .fix-number { width: 1.2rem; background: #112332; color: #e0f4fc; text-align: center; border-radius: 100%; }
    .inspection { display: grid; gap: .45rem; padding: .75rem; background: #213541; border-radius: 6px; }
    input { display: block; width: 100%; accent-color: #9edee3; }
    table { width: 100%; border-collapse: collapse; font-size: .84rem; }
    th, td { text-align: left; vertical-align: top; padding: .35rem .25rem; border-bottom: 1px solid #58717c; }
    small { display: block; }
    summary { cursor: pointer; }
    .alert { color: #ffd1a2; }
    .ranked { margin: .2rem 0; padding-left: 1.15rem; }
    li + li { margin-top: .3rem; }
</style>
