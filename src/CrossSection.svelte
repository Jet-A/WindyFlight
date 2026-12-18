<script lang="ts">
    import type { Leg } from './route';
    import { rankedAltitudes, type Column } from './weather';
    import { flagColor, missingColor, paintProfile, plotBounds, stationAt, terrainColor, utcTime,
        weatherViews, type WeatherView } from './crossSection';

    export let columns: Column[];
    export let legs: Leg[];
    export let altitudes: number[];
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
    $: if (chart && width && height) paintProfile(chart, width, height, columns, view, selection, ceiling, comparison);

    function inspectChart(event: MouseEvent) {
        const rect = chart.getBoundingClientRect();
        const { left, right } = plotBounds(rect.width, rect.height);
        selection = stationAt(columns, (event.clientX - rect.left - left) / (right - left));
    }
</script>

<section aria-label="Forecast cross-section" class="result">
    <header>
        <h3>Weather cross-section</h3>
        <span>{end.nm.toFixed(end.nm < 10 ? 1 : 0)} NM · {utcTime(columns[0].eta)}–{utcTime(end.eta)}</span>
    </header>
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
    </div>
    <div class="plot" bind:clientWidth={width}>
        <button type="button" class="chart-target" tabindex="-1" on:click={inspectChart}
            aria-label={`${weatherViews[view].name} cross-section. Use the route sample slider for keyboard navigation.`}>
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
        {#if comparison !== null}<span class="comparison">Dashed line · {ft(comparison)} ft MSL</span>{/if}
    </div>
    <p class="muted">Forecast slices use each point’s ETA. Shading between model levels is interpolated. Terrain is sampled along the route.</p>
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

<style>
    .result { display: grid; gap: .7rem; }
    header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .4rem; }
    h3, p { margin: 0; }
    .muted, header span, small { color: #bacbd7; font-size: .88em; }
    .chart-controls { display: flex; justify-content: space-between; align-items: end; flex-wrap: wrap; gap: .5rem; }
    .view-switch { display: flex; flex-wrap: wrap; gap: .25rem; }
    button, select { color: #ecf6fa; background: #213b4b; padding: .35rem .5rem; border: 1px solid #577888; border-radius: 5px; }
    button { cursor: pointer; }
    button[aria-pressed=true] { background: #a6d9e8; color: #122a38; }
    button:focus-visible, select:focus-visible, input:focus-visible { outline: 2px solid #fae38e; outline-offset: 2px; }
    .scale { display: flex; flex-wrap: wrap; align-items: center; gap: .35rem; font-size: .81rem; }
    .plot { min-width: 0; overflow: hidden; border: 1px solid #577585; border-radius: 7px; }
    .chart-target { display: block; width: 100%; padding: 0; border: 0; background: #112332; cursor: crosshair; }
    canvas { display: block; width: 100%; height: clamp(260px, 42vh, 390px); }
    .missing { background-image: repeating-linear-gradient(135deg, transparent 0 3px, #5a7385 3px 4px); }
    .cross-section-key { display: flex; flex-wrap: wrap; gap: .35rem .7rem; padding: .55rem .6rem; background: #112332; color: #e1edf6; border: 1px solid #577585; border-radius: 5px; font-size: .78rem; }
    .cross-section-key span { display: inline-flex; align-items: center; gap: .3rem; }
    .comparison { color: #fae38e; }
    i { width: .8rem; height: .65rem; border: 1px solid #607985; display: inline-block; }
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
