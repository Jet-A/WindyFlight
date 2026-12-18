<script lang="ts">
    import type { Leg } from './route';
    import { rankedAltitudes, type Cell, type Column } from './weather';

    export let columns: Column[];
    export let legs: Leg[];
    export let altitudes: number[];
    export let selection = 0;

    const ft = (value: number) => Math.round(value).toLocaleString();
    const time = (value: number) => new Date(value).toISOString().slice(11, 16) + 'Z';
    const wind = (value: number) => Math.abs(Math.round(value)) < 1 ? 'Calm along track'
        : `${Math.abs(Math.round(value))} kt ${value > 0 ? 'headwind' : 'tailwind'}`;

    $: station = columns[selection] ?? columns[0];
    $: end = columns[columns.length - 1];
    $: ranked = rankedAltitudes(columns, altitudes);
    $: flags = [...new Set(columns.flatMap(column => column.flags))];
    $: verticalGaps = columns.some(column => column.cells.some(cell => cell.issue === 'Missing vertical data'));
    $: altitudeIssues = [...new Set(columns.flatMap(column => column.cells.map(cell => cell.issue)))].filter(Boolean);

    function shade(cell: Cell) {
        if (cell.issue === 'At or below sampled terrain') return 'terrain';
        if (cell.cloud === null) return 'missing';
        if (cell.cloud >= 70) return 'dense';
        if (cell.cloud >= 35) return 'scattered';
        if (cell.cloud >= 15) return 'light';
        return 'clear';
    }
</script>

<section aria-label="Forecast cross-section" class="result">
    <header>
        <h3>Weather cross-section</h3>
        <span>{end.nm.toFixed(0)} NM · {time(columns[0].eta)}–{time(end.eta)}</span>
    </header>
    <p class="muted">Cloud cover by altitude (ft MSL) and distance. Select a column for weather at its ETA.</p>
    <div class="section-grid">
        <div class="axis" aria-hidden="true">
            {#each [...altitudes].reverse() as altitude}
                <span>{ft(altitude)}</span>
            {/each}
        </div>
        <div class="plot">
            {#each columns as column, index}
                {@const left = index === 0 ? 0 : (columns[index - 1].nm + column.nm) / 2}
                {@const right = index === columns.length - 1 ? end.nm : (column.nm + columns[index + 1].nm) / 2}
                <button type="button" class:selected={index === selection} class="column"
                    style:flex-grow={right - left} tabindex="-1"
                    aria-label={`${column.nm.toFixed(0)} NM at ${time(column.eta)}`} on:click={() => selection = index}>
                    {#each [...column.cells].reverse() as cell}
                        <span class={`cell ${shade(cell)}`}></span>
                    {/each}
                    <span class:flagged={column.flags.length > 0} class="surface"></span>
                </button>
            {/each}
        </div>
    </div>
    <div class="distance"><span>0 NM</span><span>{end.nm.toFixed(0)} NM</span></div>
    <div class="legend">
        <span><i class="clear"></i>0–14%</span><span><i class="light"></i>15–34%</span>
        <span><i class="scattered"></i>35–69%</span><span><i class="dense"></i>70–100%</span>
        <span><i class="terrain"></i>Terrain</span><span><i class="missing"></i>Missing</span>
        <span><i class="flagged"></i>Surface or daylight flag</span>
    </div>

    <div class="inspection">
        <label>Inspect distance along route
            <input type="range" min="0" max={columns.length - 1} step="1" bind:value={selection} />
        </label>
        <strong>{station.waypoint ?? `${station.nm.toFixed(0)} NM`} · {time(station.eta)}</strong>
        <p>Sampled elevation {station.terrain === null ? 'unavailable' : `${ft(station.terrain)} ft MSL`} ·
            visibility {station.visibility === null ? 'unavailable' : `${station.visibility.toFixed(1)} SM`} ·
            low cloud cover {station.lowCloud === null ? 'unavailable' : `${Math.round(station.lowCloud)}%`}</p>
        {#if station.flags.length}<p class="alert">{station.flags.join(' · ')}</p>{/if}
        <details>
            <summary>Clouds, temperature and wind by altitude</summary>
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
                <li><strong>{ft(option.altitude)} ft MSL</strong> · {Math.round(option.worstCloud)}% peak modeled cloud · {wind(option.headwind)}</li>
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
    .section-grid { display: grid; grid-template-columns: 3.4rem minmax(0, 1fr); gap: .4rem; }
    .axis, .column { display: grid; grid-auto-rows: 1rem; }
    .axis { text-align: right; font-size: .72rem; font-variant-numeric: tabular-nums; }
    .plot { display: flex; overflow: hidden; border: 1px solid #607985; border-radius: 4px; }
    .column { flex-basis: 0; min-width: 0; padding: 0; border: 0; border-radius: 0; position: relative; cursor: crosshair; }
    .column.selected::after { content: ''; position: absolute; inset: 0; box-shadow: inset 0 0 0 2px #f7ce78; pointer-events: none; }
    .cell { border-bottom: 1px solid #16253140; }
    .clear { background: #204859; }
    .light { background: #4a7887; }
    .scattered { background: #91b7c3; }
    .dense { background: #e1edf1; }
    .terrain { background: #795139; }
    .missing { background: repeating-linear-gradient(135deg, #20323c 0 3px, #49606c 3px 5px); }
    .surface { height: .3rem; background: #25343e; }
    .flagged { background: #f0a264; }
    .distance { display: flex; justify-content: space-between; margin-left: 3.8rem; font-size: .78rem; }
    .legend { display: flex; flex-wrap: wrap; gap: .35rem .7rem; font-size: .75rem; }
    .legend span { display: inline-flex; align-items: center; gap: .25rem; }
    i { width: .8rem; height: .65rem; border: 1px solid #607985; display: inline-block; }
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
