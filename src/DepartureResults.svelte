<script lang="ts">
    import { pairFits, passes, passingWindows, type Pair, type Timing } from './departureScan';

    export let outbound: Timing[];
    export let inbound: Timing[];
    export let pairs: Pair[];
    export let minimumStay: number;
    export let stepMinutes: number;
    export let onApply: (pair: Pair) => void;
    let gridOpen = false;

    const utc = (time: number) => new Date(time).toISOString().slice(5, 16).replace('T', ' ') + 'Z';
    const clock = (time: number) => new Date(time).toISOString().slice(11, 16) + 'Z';
    const date = (time: number) => new Date(time).toISOString().slice(5, 10);
    const finish = (pair: Pair) => pair.inbound?.arrival ?? pair.outbound.arrival;
    const outcome = (timing: Timing) => timing.altitude === null ? timing.issue
        : `${timing.altitude.toLocaleString()} ft MSL · ${Math.round(timing.peakCloud ?? 0)}% peak modeled cloud`;
    $: passing = pairs.filter(passes).length;
    $: windows = passingWindows(pairs, stepMinutes);
    $: alternatives = bestPerDeparture(pairs);

    function bestPerDeparture(ranked: Pair[]) {
        const best: Pair[] = [];
        const seen = new Set<number>();
        for (const pair of ranked) {
            if (seen.has(pair.outbound.departure)) continue;
            seen.add(pair.outbound.departure);
            best.push(pair);
            if (best.length === 5) break;
        }
        return best;
    }

    function cellLabel(out: Timing, home: Timing) {
        const issues = [out.issue, home.issue].filter(Boolean).join('. ');
        return `Out ${utc(out.departure)}, return ${utc(home.departure)}. ${issues || 'Both legs passed the weather screen'}.`;
    }
</script>

<section class="departure-results" aria-label="Departure scan results">
    <h3>Departure windows</h3>
    <p><strong>{passing} of {pairs.length}</strong> {inbound.length ? 'round-trip schedules' : 'departures'} passed the weather screen.</p>
    {#if windows.length}
        <div class="passing-windows">
            <strong>{inbound.length ? 'Outbound windows with a passing return' : 'Passing departure windows'}</strong>
            <ul>{#each windows as window}<li>{utc(window.start)}{#if window.end !== window.start} to {utc(window.end)}{/if} · {window.count} {window.count === 1 ? 'departure' : 'departures'}</li>{/each}</ul>
        </div>
    {/if}
    <p class="muted">Ranking favors options that pass on every leg, then lower peak modeled clouds and less headwind. Published airspace and live restrictions are reviewed separately.</p>
    {#if !passing}<p class="flag">No schedule passed. Compare the limiting conditions before changing your plan.</p>{/if}

    <ol class="alternatives">
        {#each alternatives as pair (pair.outbound.departure)}
            <li class:limited={!passes(pair)}>
                <div class="pair-title"><strong>Out {utc(pair.outbound.departure)}{#if pair.inbound} · Return {utc(pair.inbound.departure)}{/if}</strong>
                    <span>{passes(pair) ? 'Passed screen' : 'Weather flag'}</span></div>
                <p>{pair.inbound ? 'Home' : 'Arrival'} {utc(finish(pair))}</p>
                <p class="muted">Outbound · {outcome(pair.outbound)}</p>
                {#if pair.inbound}<p class="muted">Return · {outcome(pair.inbound)}</p>{/if}
                <button type="button" on:click={() => onApply(pair)}>View cross-sections</button>
            </li>
        {/each}
    </ol>

    {#if inbound.length}
        <details bind:open={gridOpen}>
            <summary>Compare all outbound and return times</summary>
            {#if gridOpen}
            <p class="muted">Rows are outbound departures. Columns are return departures. A dash means the planned stay does not fit.</p>
            <div class="matrix" role="region" aria-label="Scrollable schedule comparison">
                <table aria-label="Weather screening by outbound and return departure in UTC">
                    <thead><tr><th scope="col">Out / Return</th>
                        {#each inbound as home (home.departure)}<th scope="col">{clock(home.departure)}<small>{date(home.departure)}</small></th>{/each}
                    </tr></thead>
                    <tbody>
                        {#each outbound as out (out.departure)}
                            <tr><th scope="row">{clock(out.departure)}<small>{date(out.departure)}</small></th>
                                {#each inbound as home (home.departure)}
                                    <td>{#if pairFits(out, home, minimumStay)}
                                        <button type="button" class:limited={!out.options || !home.options} title={cellLabel(out, home)}
                                            aria-label={cellLabel(out, home)} on:click={() => onApply({ outbound: out, inbound: home })}>
                                            {out.options && home.options ? 'Pass' : 'Flag'}
                                        </button>
                                    {:else}<span aria-label="Stay does not fit">—</span>{/if}</td>
                                {/each}
                            </tr>
                        {/each}
                    </tbody>
                </table>
            </div>
            {/if}
        </details>
    {:else if pairs.length > alternatives.length}
        <details>
            <summary>Review all departures</summary>
            <ul class="alternatives">
                {#each pairs as pair (pair.outbound.departure)}
                    <li><strong>{utc(pair.outbound.departure)}</strong><p>{outcome(pair.outbound)}</p>
                        <button type="button" on:click={() => onApply(pair)}>View cross-section</button></li>
                {/each}
            </ul>
        </details>
    {/if}
</section>

<style>
    .departure-results { min-width: 0; display: grid; gap: .55rem; }
    h3, p { margin: 0; }
    .muted { color: #bacbd7; font-size: .86rem; }
    .flag { color: #ffcf9f; }
    .passing-windows { padding: .5rem .65rem; background: #213f43; border: 1px solid #547782; border-radius: 6px; }
    .passing-windows ul { padding-left: 1.1rem; margin: .2rem 0 0; }
    .alternatives { display: grid; gap: .4rem; padding: 0; margin: 0; list-style: none; }
    .alternatives li { display: grid; gap: .25rem; padding: .55rem .65rem; border: 1px solid #547782; background: #203843; border-radius: 6px; }
    .alternatives li.limited { border-color: #9c744c; }
    .pair-title { display: flex; justify-content: space-between; flex-wrap: wrap; gap: .25rem .7rem; }
    .pair-title span { font-size: .8rem; color: #c6efe1; }
    .limited .pair-title span { color: #ffcf9f; }
    button { width: fit-content; background: #264955; color: inherit; padding: .28rem .4rem; border: 1px solid #6c969c; border-radius: 4px; cursor: pointer; }
    button:focus-visible, .matrix:focus-visible { outline: 2px solid #fae38e; outline-offset: 2px; }
    .matrix { max-height: 21rem; width: 100%; overflow: auto; margin-top: .4rem; border: 1px solid #5e7883; }
    table { border-spacing: 0; min-width: 100%; text-align: center; font-size: .77rem; }
    th, td { padding: .25rem .35rem; white-space: nowrap; border-bottom: 1px solid #45626d; }
    thead th { background: #243944; position: sticky; top: 0; }
    tbody th { position: sticky; left: 0; background: #243944; }
    thead th:first-child { left: 0; z-index: 1; }
    small { display: block; color: #bacbd7; }
    td button.limited { background: #583f32; border-color: #aa7956; }
    summary { cursor: pointer; }
</style>
