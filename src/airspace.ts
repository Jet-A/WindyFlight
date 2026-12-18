import type { Station } from './route';

const serviceRoot = 'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services';
export const airspaceKinds = {
    B: { label: 'Class B', color: '#78baff' },
    C: { label: 'Class C', color: '#ed9bf5' },
    D: { label: 'Class D', color: '#8be1e9' },
    MOA: { label: 'MOA', color: '#ffc682' },
    R: { label: 'Restricted', color: '#ff8580' },
    P: { label: 'Prohibited', color: '#fda7ab' },
    W: { label: 'Warning', color: '#f2dd9d' },
    A: { label: 'Alert', color: '#e9b790' },
    NSA: { label: 'National Security Area', color: '#e9a9bf' },
    CFA: { label: 'Controlled Firing Area', color: '#efb0a1' },
    DA: { label: 'Danger Area', color: '#efb0a1' },
};

export type AirspaceKind = keyof typeof airspaceKinds;
type Coordinate = [number, number];
type Ring = Coordinate[];
type Attributes = Record<string, string | number | null | undefined>;
interface Feature { attributes: Attributes; geometry?: { rings: Ring[] } }
interface Limit { reference: 'msl' | 'surface' | 'flight' | 'unlimited' | 'unknown'; feet: number; text: string }

export interface AirspaceSpan {
    id: string;
    name: string;
    kind: AirspaceKind;
    entry: number;
    exit: number;
    floor: Limit;
    ceiling: Limit;
    exclusion: boolean;
    schedule: string;
    agency: string;
    notes: string;
}

export interface AirspaceReport {
    spans: AirspaceSpan[];
    unavailable: string[];
}

function longitudeNear(lon: number, reference: number) {
    return lon + 360 * Math.round((reference - lon) / 360);
}

function splitPath(stations: Station[]) {
    const paths: Coordinate[][] = [];
    let path: Coordinate[] = [[stations[0].lon, stations[0].lat]];
    for (let index = 1; index < stations.length; index++) {
        const from = stations[index - 1];
        const to = stations[index];
        if (from.nm === to.nm) continue;
        const unwrapped = longitudeNear(to.lon, from.lon);
        const boundary = unwrapped > 180 ? 180 : unwrapped < -180 ? -180 : null;
        if (boundary !== null) {
            const lat = from.lat + (to.lat - from.lat) * (boundary - from.lon) / (unwrapped - from.lon);
            path.push([boundary, lat]);
            paths.push(path);
            path = [[-boundary, lat]];
        }
        path.push([to.lon, to.lat]);
    }
    if (path.length > 1) paths.push(path);
    return paths;
}

async function queryLayer(stations: Station[], special: boolean, signal: AbortSignal) {
    const features = new Map<number, Feature>();
    const service = special ? 'Special_Use_Airspace' : 'Class_Airspace';
    for (let index = 0; index < stations.length - 1; index += 16) {
        const paths = splitPath(stations.slice(index, index + 17));
        if (!paths.length) continue;
        const query = new URLSearchParams({
            f: 'json',
            where: special ? '1=1' : "CLASS IN ('B','C','D')",
            geometry: JSON.stringify({ paths: paths.map(path => path.map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)])) }),
            geometryType: 'esriGeometryPolyline',
            inSR: '4326',
            outSR: '4326',
            spatialRel: 'esriSpatialRelIntersects',
            outFields: `OBJECTID,NAME,CLASS,TYPE_CODE,LOWER_VAL,LOWER_UOM,LOWER_CODE,LOWER_DESC,UPPER_VAL,UPPER_UOM,UPPER_CODE,UPPER_DESC,EXCLUSION,CONT_AGENT,${special ? 'TIMESOFUSE,REMARKS' : 'WKHR_CODE,WKHR_RMK'}`,
            returnGeometry: 'true',
        });
        const response = await fetch(`${serviceRoot}/${service}/FeatureServer/0/query?${query}`, { signal });
        if (!response.ok) throw new Error(`${service} returned HTTP ${response.status}.`);
        const data = await response.json() as { features?: Feature[]; exceededTransferLimit?: boolean };
        if (!Array.isArray(data.features) || data.exceededTransferLimit) throw new Error(`${service} returned incomplete data.`);
        for (const feature of data.features) {
            if (!feature.geometry?.rings?.length) throw new Error(`${service} returned a feature without geometry.`);
            features.set(Number(feature.attributes.OBJECTID), feature);
        }
    }
    return [...features.values()];
}

function cross(ax: number, ay: number, bx: number, by: number) {
    return ax * by - ay * bx;
}

const epsilon = 1e-10;

// Split each route segment at polygon edges, then test the midpoint of each interval.
// The even-odd rule preserves internal holes and disjoint polygons in FAA rings.
function insideIntervals(a: Coordinate, b: Coordinate, rings: Ring[]) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const cuts = [0, 1];
    for (const ring of rings) {
        for (let index = 0; index < ring.length; index++) {
            const [x, y] = ring[index];
            const [nextX, nextY] = ring[(index + 1) % ring.length];
            const sx = nextX - x;
            const sy = nextY - y;
            const denominator = cross(dx, dy, sx, sy);
            if (Math.abs(denominator) < epsilon) {
                if (Math.abs(cross(x - a[0], y - a[1], dx, dy)) < epsilon) {
                    const squaredLength = dx * dx + dy * dy;
                    for (const [px, py] of [[x, y], [nextX, nextY]]) {
                        const part = ((px - a[0]) * dx + (py - a[1]) * dy) / squaredLength;
                        if (part > 0 && part < 1) cuts.push(part);
                    }
                }
                continue;
            }
            const t = cross(x - a[0], y - a[1], sx, sy) / denominator;
            const u = cross(x - a[0], y - a[1], dx, dy) / denominator;
            if (t > 0 && t < 1 && u >= -epsilon && u <= 1 + epsilon) cuts.push(t);
        }
    }
    cuts.sort((first, second) => first - second);
    const spans: [number, number][] = [];
    for (let index = 1; index < cuts.length; index++) {
        const start = cuts[index - 1];
        const end = cuts[index];
        if (end - start < epsilon) continue;
        const midpoint = (start + end) / 2;
        if (inPolygon([a[0] + dx * midpoint, a[1] + dy * midpoint], rings)) spans.push([start, end]);
    }
    return spans;
}

function inPolygon([x, y]: Coordinate, rings: Ring[]) {
    let inside = false;
    for (const ring of rings) {
        let [ax, ay] = ring[ring.length - 1];
        for (const [bx, by] of ring) {
            if ((ax !== bx || ay !== by) && Math.abs(cross(x - ax, y - ay, bx - ax, by - ay)) < epsilon
                && (x - ax) * (x - bx) + (y - ay) * (y - by) <= epsilon) return true;
            if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside;
            ax = bx;
            ay = by;
        }
    }
    return inside;
}

function parseLimit(attrs: Attributes, prefix: 'LOWER' | 'UPPER'): Limit {
    const raw = attrs[`${prefix}_VAL`];
    const code = attrs[`${prefix}_CODE`];
    const unit = attrs[`${prefix}_UOM`];
    const descriptor = attrs[`${prefix}_DESC`];
    const number = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
    const boundary = descriptor === 'TNI' || descriptor === 'ANI' ? ' (exclusive)' : '';
    if (code === 'UNLTD') return { reference: 'unlimited', feet: Infinity, text: 'Unlimited' };
    if (code === 'SFC' && number === 0) return { reference: 'surface', feet: 0, text: 'SFC' + boundary };
    if (code === 'BYNOTAM') return { reference: 'unknown', feet: NaN, text: 'By NOTAM' };
    if (Number.isFinite(number) && number > -1000) {
        if (code === 'MSL' && unit === 'FT') return { reference: 'msl', feet: number, text: `${number.toLocaleString()} ft MSL${boundary}` };
        if (code === 'SFC' && unit === 'FT') return { reference: 'surface', feet: number, text: `${number.toLocaleString()} ft AGL${boundary}` };
        if (code === 'STD' && unit === 'FL') return { reference: 'flight', feet: number * 100, text: `FL${String(number).padStart(3, '0')}${boundary}` };
        if (code === 'STD' && unit === 'FT') return { reference: 'flight', feet: number, text: `${number.toLocaleString()} ft pressure altitude${boundary}` };
    }
    return { reference: 'unknown', feet: NaN, text: 'Unresolved limit' };
}

export function displayLimit(limit: Limit, terrain: number | null) {
    if (limit.reference === 'unknown') return null;
    if (limit.reference === 'surface') return terrain === null ? null : terrain + limit.feet;
    return limit.feet;
}

export function intersectAirspaces(stations: Station[], features: Feature[], special: boolean) {
    const result: AirspaceSpan[] = [];
    for (const feature of features) {
        const attrs = feature.attributes;
        const type = String(special ? attrs.TYPE_CODE : attrs.CLASS);
        const kind = (special && type === 'D' ? 'DA' : type) as AirspaceKind;
        if (!Object.hasOwn(airspaceKinds, kind)) continue;
        const rings = feature.geometry?.rings.filter(ring => ring.length >= 4) ?? [];
        const name = String(attrs.NAME ?? airspaceKinds[kind].label);
        const metadata = {
            name, kind, floor: parseLimit(attrs, 'LOWER'), ceiling: parseLimit(attrs, 'UPPER'),
            exclusion: String(attrs.EXCLUSION) === '1',
            schedule: String((special ? attrs.TIMESOFUSE : attrs.WKHR_RMK ?? (attrs.WKHR_CODE === 'H24' ? 'Continuous' : '')) ?? ''),
            agency: String(attrs.CONT_AGENT ?? ''),
            notes: String(attrs.REMARKS ?? ''),
        };
        const featureSpans: AirspaceSpan[] = [];
        for (let index = 1; index < stations.length; index++) {
            const a = stations[index - 1];
            const b = stations[index];
            if (a.nm === b.nm) continue;
            const lon = longitudeNear(b.lon, a.lon);
            const localRings = rings.map(ring => ring.map(([x, y]): Coordinate => [longitudeNear(x, (a.lon + lon) / 2), y]));
            for (const [entryPart, exitPart] of insideIntervals([a.lon, a.lat], [lon, b.lat], localRings)) {
                const entry = a.nm + (b.nm - a.nm) * entryPart;
                const exit = a.nm + (b.nm - a.nm) * exitPart;
                const previous = featureSpans.at(-1);
                if (previous && Math.abs(previous.exit - entry) < .0001) previous.exit = exit;
                else featureSpans.push({ ...metadata, id: `${special}-${attrs.OBJECTID}-${featureSpans.length}`, entry, exit });
            }
        }
        result.push(...featureSpans);
    }
    return result.sort((a, b) => a.entry - b.entry);
}

export async function fetchAirspaces(stations: Station[], signal: AbortSignal): Promise<AirspaceReport> {
    const request = AbortSignal.any([signal, AbortSignal.timeout(18000)]);
    const results = await Promise.allSettled([queryLayer(stations, false, request), queryLayer(stations, true, request)]);
    const spans: AirspaceSpan[] = [];
    const unavailable: string[] = [];
    results.forEach((result, index) => {
        if (result.status === 'fulfilled') spans.push(...intersectAirspaces(stations, result.value, index === 1));
        else unavailable.push(index === 0 ? 'Class B/C/D' : 'Special-use airspace');
    });
    return { spans: spans.sort((a, b) => a.entry - b.entry), unavailable };
}

export function reverseAirspaces(report: AirspaceReport, distance: number): AirspaceReport {
    return {
        ...report,
        spans: report.spans.map(span => ({ ...span, entry: distance - span.exit, exit: distance - span.entry }))
            .sort((a, b) => a.entry - b.entry),
    };
}
