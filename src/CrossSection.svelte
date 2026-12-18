<script lang="ts">
    import { onDestroy } from 'svelte';
    import type { Leg } from './route';
    import { airspaceKinds, type AirspaceKind, type AirspaceReport, type AirspaceSpan } from './airspace';
    import { interpolateProfile, rankedAltitudes, type Column } from './weather';
    import { flagColor, freezingColor, missingColor, paintProfile, plotBounds, stationAt, terrainColor, utcTime,
        weatherViews, type WeatherView } from './crossSection';

    export let columns: Column[];
    export let legs: Leg[];
    export let altitudes: number[];
    export let airspace: AirspaceReport;
    export let selection = 0;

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
    let windowPanel: HTMLDialogElement | undefined;
    let expandButton: HTMLButtonElement;
    let expanded = false;
    let showFreezing = true;
    let showAirspace = true;
    let airspaceFilter = 'all';
    let selectedAirspace = '';
    let probe: number | undefined;

    $: station = columns[selection] ?? columns[0];
    $: end = columns[columns.length - 1];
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
    $: stationAirspaces = [...new Set(visibleAirspaces.filter(span => station.nm >= span.entry && station.nm <= span.exit)
        .map(span => span.name))];
    $: probeBelowTerrain = probe !== undefined && station.terrain !== null && probe <= station.terrain;
    $: reading = probe !== undefined && Number.isFinite(probe) && probe >= 0 && probe <= 18000 && !probeBelowTerrain
        ? interpolateProfile(station.profile, probe) : null;
    $: if (chart && width && height) {
        paintProfile(chart, width, height, columns, view, selection, ceiling, comparison, showFreezing, probe,
            visibleAirspaces, selectedAirspace);
    }

    function toggleExpanded() {
        if (windowPanel) {
            closeExpanded();
            return;
        }
        const dialog = document.createElement('dialog');
        dialog.className = 'windyflight-expanded-chart';
        dialog.setAttribute('aria-labelledby', 'windyflight-cross-section-heading');
        dialog.addEventListener('close', onDialogClose);
        document.body.append(dialog);
        windowPanel = dialog;
        dialog.append(content);
        try {
            dialog.showModal();
            expanded = true;
            expandButton.focus({ preventScroll: true });
        } catch {
            // Keep the chart usable if the host prevents native modal dialogs.
            dialog.setAttribute('open', '');
            dialog.addEventListener('keydown', event => {
                if (event.key === 'Escape') closeExpanded();
            });
            expanded = true;
            expandButton.focus({ preventScroll: true });
        }
    }

    function closeExpanded(restoreFocus = true) {
        if (!windowPanel) return;
        const dialog = windowPanel;
        windowPanel = undefined;
        expanded = false;
        dock.append(content);
        dialog.removeEventListener('close', onDialogClose);
        if (dialog.open) dialog.close();
        dialog.remove();
        if (restoreFocus) expandButton.focus({ preventScroll: true });
    }

    function onDialogClose() { closeExpanded(); }
    onDestroy(() => closeExpanded(false));

    function inspectChart(event: MouseEvent) {
        const rect = chart.getBoundingClientRect();
        const { left, right, top, bottom } = plotBounds(rect.width, rect.height);
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        if (x < left || x > right) return;
        selection = stationAt(columns, (x - left) / (right - left));
        if (y >= top && y <= bottom) probe = Math.round((bottom - y) / (bottom - top) * ceiling / 100) * 100;
    }

    function selectAirspace(span: AirspaceSpan) {
        selectedAirspace = selectedAirspace === span.id ? '' : span.id;
        if (selectedAirspace) selection = stationAt(columns, (span.entry + span.exit) / 2 / end.nm);
    }

    function etaAt(nm: number) {
        return utcTime(columns[0].eta + nm / end.nm * (end.eta - columns[0].eta));
    }
</script>

<div bind:this={dock} class="cross-section-dock">
<section bind:this={content} class="result" class:expanded>
    <header>
        <div class="chart-title">
            <h3 id="windyflight-cross-section-heading">Weather cross-section</h3>
            <span>{end.nm.toFixed(end.nm < 10 ? 1 : 0)} NM · {utcTime(columns[0].eta)}–{utcTime(end.eta)}</span>
        </div>
        <button type="button" class="expand" bind:this={expandButton} on:click={toggleExpanded}>
            {expanded ? 'Return to planner' : 'Expand chart'}
        </button>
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
            <label class="overlays"><input type="checkbox" bind:checked={showAirspace} /> FAA airspace</label>
        </div>
        {#if showAirspace && airspace.spans.length}
            <label class="scale">Airspace types
                <select bind:value={airspaceFilter}>
                    <option value="all">All shown types</option><option value="class">Class B, C and D</option>
                    <option value="special">Special-use airspace</option>
                </select>
            </label>
        {/if}
    </div>
    <div class="chart-probe" aria-label="Weather at selected altitude">
        <label>Inspect altitude (ft MSL)<input type="number" min="0" max="18000" step="100" placeholder="Click chart or enter altitude" bind:value={probe}
            on:change={() => { if (probe !== undefined && probe > ceiling && probe <= 18000) ceiling = probe <= 9000 ? 9000 : probe <= 15000 ? 15000 : 18000; }} /></label>
        {#if reading}
            <div class="probe-reading" aria-live="polite">
                <strong>{station.nm.toFixed(1)} NM · {utcTime(station.eta)}</strong>
                <span>{reading.cloud === null ? 'Cloud unavailable' : `${Math.round(reading.cloud)}% cloud`} ·
                    {reading.temperature === null ? 'Temperature unavailable' : `${reading.temperature.toFixed(1)}°C`} ·
                    {reading.headwind === null ? 'Wind unavailable' : wind(reading.headwind)}</span>
            </div>
        {:else if probeBelowTerrain}
            <span class="alert">At or below sampled terrain at {station.nm.toFixed(1)} NM.</span>
        {/if}
    </div>
    <div class="plot" bind:clientWidth={width}>
        <button type="button" class="chart-target" tabindex="-1" on:click={inspectChart}
            aria-label={`${weatherViews[view].name} cross-section. Use the route sample and altitude fields for keyboard navigation.`}>
            <canvas bind:this={chart} bind:clientHeight={height} aria-hidden="true"></canvas>
        </button>
    </div>
    <div class="cross-section-key" aria-label="Cross-section legend">
        {#each weatherViews[view].legend as label, index}
            <span><i style:background={weatherViews[view].colors[index]}></i>{label}</span>
        {/each}
        <span><i style:background={terrainColor}></i>Sampled terrain</span>
        <span><i class="missing" style:background-color={missingColor}></i>No model coverage</span>
        <span><i style:background={flagColor}></i>Surface or daylight flag</span>
        {#if showFreezing}<span><i style:background={freezingColor}></i>Freezing level (0°C)</span>{/if}
        {#each visibleKinds as kind}
            <span><i class="airspace-swatch" style:--airspace-color={airspaceKinds[kind].color}></i>{airspaceKinds[kind].label}</span>
        {/each}
        {#if comparison !== null}<span class="comparison">Dashed line · {ft(comparison)} ft MSL</span>{/if}
    </div>
    <p class="muted">Forecast slices use each point’s ETA. Weather between model levels is interpolated. Terrain is sampled along the route.
        {#if showFreezing}Dashed freezing segments use pressure-level estimates where the forecast freezing height is unavailable.{/if}</p>
    {#if showAirspace}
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
        {#each waypoints as { column, index }, label}
            <li><button type="button" aria-pressed={selection === index} on:click={() => selection = index}>
                <span class="fix-number">{label + 1}</span><strong>{column.waypoint}</strong><span>{utcTime(column.eta)}</span>
            </button></li>
        {/each}
    </ol>

    <div class="inspection">
        <label>Inspect route sample
            <input type="range" min="0" max={columns.length - 1} step="1" bind:value={selection} />
        </label>
        <strong>{station.waypoint ? `${station.waypoint} · ` : ''}{station.nm.toFixed(1)} NM · {utcTime(station.eta)}</strong>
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
    :global(dialog.windyflight-expanded-chart[open]) { position: fixed; inset: 0; z-index: 2147483647; margin: auto; box-sizing: border-box; width: min(96vw, 1480px); height: 94dvh; max-width: none; max-height: none; border: 1px solid #577585; border-radius: 12px; padding: clamp(.7rem, 2vw, 1.5rem); overflow: auto; overscroll-behavior: contain; background: #172733; color: #edf7f7; color-scheme: dark; }
    :global(dialog.windyflight-expanded-chart::backdrop) { background: #07121ccd; }
    .result { display: grid; gap: .7rem; min-width: 0; }
    header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .4rem; }
    .expanded header { position: sticky; top: 0; z-index: 1; background: #172733; padding-block: .3rem; }
    .chart-title { display: flex; flex-wrap: wrap; align-items: baseline; gap: .2rem .65rem; }
    .expand { font-weight: 650; }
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
    .chart-probe { display: flex; flex-wrap: wrap; align-items: end; gap: .4rem 1rem; padding: .55rem; background: #1e3543; border-radius: 5px; font-size: .84rem; }
    .chart-probe label, .probe-reading { display: grid; gap: .15rem; }
    .chart-probe input { width: min(100%, 12rem); box-sizing: border-box; }
    .plot { min-width: 0; overflow: hidden; border: 1px solid #577585; border-radius: 7px; }
    .chart-target { display: block; width: 100%; padding: 0; border: 0; background: #112332; cursor: crosshair; }
    canvas { display: block; width: 100%; height: clamp(260px, 42vh, 390px); }
    .expanded canvas { height: clamp(255px, 60dvh, 760px); }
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
