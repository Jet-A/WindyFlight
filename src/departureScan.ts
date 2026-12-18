import type { Station } from './route';
import { buildColumns, rankedAltitudes, type Column, type fetchForecasts, type Limits } from './weather';

const hour = 3_600_000;
const minute = 60_000;
export type Forecasts = Awaited<ReturnType<typeof fetchForecasts>>;

export interface ScanLeg {
    stations: Station[];
    speed: number;
    forecasts: Forecasts;
}

export interface Timing {
    departure: number;
    arrival: number;
    options: number;
    altitude: number | null;
    peakCloud: number | null;
    headwind: number | null;
    constrained: number;
    issue: string;
}

export interface Pair {
    outbound: Timing;
    inbound?: Timing;
}

export interface Schedule {
    outbound: number[];
    inbound: number[];
    minimumStay: number;
}

export function duration(distance: number, speed: number) {
    return distance / speed * hour;
}

export function scheduleTimes(start: number, deadline: number, outboundDuration: number,
    returnDuration: number | null, stayMinutes: number, stepMinutes: number): Schedule {
    const step = stepMinutes * minute;
    const minimumStay = returnDuration === null ? 0 : stayMinutes * minute;
    const times = (first: number, latest: number) => Array.from({
        length: Math.max(0, Math.floor((latest - first) / step) + 1),
    }, (_, index) => first + index * step);
    const lastReturn = deadline - (returnDuration ?? 0);
    const firstReturn = Math.ceil((start + outboundDuration + minimumStay) / minute) * minute;
    return {
        outbound: times(start, returnDuration === null ? deadline - outboundDuration : lastReturn - minimumStay - outboundDuration),
        inbound: returnDuration === null ? [] : times(firstReturn, lastReturn),
        minimumStay,
    };
}

function describeIssue(columns: Column[], altitudes: number[]) {
    const priorities = ['Thunderstorm signal', 'Heavy or freezing precipitation signal', 'Fog signal',
        'Low modeled visibility', 'Night in forecast window', 'Missing surface data'];
    const describe = (column: Column, issue: string) =>
        `${issue} near ${column.waypoint || `${column.nm.toFixed(0)} NM`}`;
    const flagged = columns.filter(column => column.flags.length);
    if (flagged.length) {
        const issue = priorities.find(flag => flagged.some(column => column.flags.includes(flag))) ?? flagged[0].flags[0];
        const column = flagged.find(column => column.flags.includes(issue)) ?? flagged[0];
        return { constrained: flagged.length / columns.length, issue: describe(column, issue) };
    }
    const byAltitude = altitudes.map((_, index) => columns.filter(column => column.cells[index].issue));
    const leastConstrained = byAltitude.reduce((best, current) => current.length < best.length ? current : best);
    const index = byAltitude.indexOf(leastConstrained);
    const first = leastConstrained[0];
    return {
        constrained: leastConstrained.length / columns.length,
        issue: first ? describe(first, first.cells[index].issue) : 'No single cruise altitude passed the route screen',
    };
}

export async function screenDepartures(leg: ScanLeg, departures: number[], altitudes: number[], limits: Limits,
    signal: AbortSignal): Promise<Timing[]> {
    const times: Timing[] = [];
    for (const departure of departures) {
        signal.throwIfAborted();
        const columns = buildColumns(leg.stations, leg.forecasts, departure, leg.speed, altitudes, limits);
        const best = rankedAltitudes(columns, altitudes);
        const option = best[0];
        const limiting = option ? { constrained: 0, issue: '' } : describeIssue(columns, altitudes);
        times.push({ departure, arrival: columns[columns.length - 1].eta, options: best.length,
            altitude: option?.altitude ?? null, peakCloud: option?.worstCloud ?? null,
            headwind: option?.headwind ?? null, ...limiting });
        if (times.length % 4 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    return times;
}

export function pairFits(outbound: Timing, inbound: Timing, minimumStay: number) {
    return inbound.departure >= outbound.arrival + minimumStay;
}

export function passes(pair: Pair) {
    return Boolean(pair.outbound.options && (pair.inbound?.options ?? 1));
}

export function passingWindows(pairs: Pair[], stepMinutes: number) {
    const departures = [...new Set(pairs.filter(passes).map(pair => pair.outbound.departure))].sort((a, b) => a - b);
    const windows: { start: number; end: number; count: number }[] = [];
    for (const departure of departures) {
        const previous = windows.at(-1);
        if (!previous || departure - previous.end !== stepMinutes * minute) {
            windows.push({ start: departure, end: departure, count: 1 });
        } else {
            previous.end = departure;
            previous.count++;
        }
    }
    return windows;
}

export function rankPairs(outbound: Timing[], inbound: Timing[], minimumStay: number, roundTrip: boolean) {
    const pairs: Pair[] = outbound.flatMap(out => roundTrip
        ? inbound.filter(home => pairFits(out, home, minimumStay)).map(home => ({ outbound: out, inbound: home }))
        : [{ outbound: out }]);
    const failed = (pair: Pair) => Number(!pair.outbound.options) + Number(pair.inbound?.options === 0);
    const penalty = (pair: Pair) => pair.outbound.constrained + (pair.inbound?.constrained ?? 0);
    const cloud = (pair: Pair) => Math.max(pair.outbound.peakCloud ?? 100, pair.inbound?.peakCloud ?? 0);
    const wind = (pair: Pair) => (pair.outbound.headwind ?? 0) + (pair.inbound?.headwind ?? 0);
    return pairs.sort((a, b) => failed(a) - failed(b) || penalty(a) - penalty(b)
        || cloud(a) - cloud(b) || wind(a) - wind(b) || a.outbound.departure - b.outbound.departure
        || (a.inbound?.arrival ?? a.outbound.arrival) - (b.inbound?.arrival ?? b.outbound.arrival));
}
