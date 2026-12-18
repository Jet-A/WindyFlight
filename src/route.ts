export interface Point {
    lat: number;
    lon: number;
}

export interface Waypoint extends Point {
    name: string;
}

export interface Station extends Point {
    nm: number;
    course: number;
    waypoint?: string;
    terrainAhead?: TerrainSample[];
}

export interface TerrainSample {
    nm: number;
    terrain: number | null;
}

export interface Leg {
    from: string;
    to: string;
    start: number;
    end: number;
}

export const maxWaypoints = 24;
const radians = Math.PI / 180;

export function validPoint({ lat, lon }: Point) {
    return Number.isFinite(lat) && Math.abs(lat) <= 85 && Number.isFinite(lon) && Math.abs(lon) <= 180;
}

function angularDistance(a: Point, b: Point) {
    const halfLat = Math.sin((b.lat - a.lat) * radians / 2);
    const halfLon = Math.sin((b.lon - a.lon) * radians / 2);
    const haversine = halfLat ** 2 + Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * halfLon ** 2;
    return 2 * Math.asin(Math.sqrt(Math.min(1, haversine)));
}

function bearing(a: Point, b: Point) {
    const delta = (b.lon - a.lon) * radians;
    const from = a.lat * radians;
    const to = b.lat * radians;
    return Math.atan2(Math.sin(delta) * Math.cos(to),
        Math.cos(from) * Math.sin(to) - Math.sin(from) * Math.cos(to) * Math.cos(delta)) / radians;
}

function advance(point: Point, heading: number, angle: number): Point {
    const lat = point.lat * radians;
    const direction = heading * radians;
    const nextLat = Math.asin(Math.sin(lat) * Math.cos(angle) + Math.cos(lat) * Math.sin(angle) * Math.cos(direction));
    const delta = Math.atan2(Math.sin(direction) * Math.sin(angle) * Math.cos(lat),
        Math.cos(angle) - Math.sin(lat) * Math.sin(nextLat));
    return { lat: nextLat / radians, lon: ((point.lon + delta / radians + 540) % 360) - 180 };
}

export function routePosition(stations: Station[], nm: number): Point {
    const end = stations.findIndex(station => station.nm >= nm);
    if (end < 0) return stations[stations.length - 1];
    if (end === 0 || stations[end].nm === nm) return stations[end];
    const start = stations[end - 1];
    return advance(start, start.course, (nm - start.nm) / 3440.065);
}

export function offsetStation(station: Station, offsetNM: number): Station {
    const position = advance(station, station.course + 90, offsetNM / 3440.065);
    return { ...position, nm: station.nm, course: station.course };
}

export function sampleRoute(waypoints: Waypoint[]) {
    const stations: Station[] = [];
    const legs: Leg[] = [];
    let nm = 0;
    for (let index = 1; index < waypoints.length; index++) {
        const from = waypoints[index - 1];
        const to = waypoints[index];
        const angle = angularDistance(from, to);
        const distance = angle * 3440.065;
        if (distance < 0.1) throw new Error(`${from.name} and ${to.name} are less than 0.1 NM apart.`);
        if (nm + distance > 4000) throw new Error('Keep the outbound route within 4,000 NM.');

        const course = bearing(from, to);
        // Keep the bearings on both sides of a turn, even though the ETA is shared.
        const start = stations.length;
        stations.push({ ...from, nm, course, waypoint: from.name });
        const steps = Math.ceil(distance / 20);
        for (let step = 1; step < steps; step++) {
            const point = advance(from, course, angle * step / steps);
            stations.push({ ...point, nm: nm + distance * step / steps, course: bearing(point, to) });
        }
        nm += distance;
        const finalCourse = bearing(to, from) + 180;
        stations.push({ ...to, nm, course: finalCourse, waypoint: to.name });
        legs.push({ from: from.name, to: to.name, start, end: stations.length });
    }
    return { stations, legs, nm };
}

export function parseGpx(text: string): Waypoint[] {
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    if (xml.documentElement.localName !== 'gpx') throw new Error('Choose a valid GPX file.');
    const routes = xml.getElementsByTagNameNS('*', 'rte');
    const tracks = xml.getElementsByTagNameNS('*', 'trk');
    if (routes.length > 1 || tracks.length > 1) throw new Error('Import one GPX route or track at a time.');
    const segments = tracks[0]?.getElementsByTagNameNS('*', 'trkseg');
    if (!routes.length && segments && segments.length > 1) {
        throw new Error('Convert the GPX track to a single route before importing.');
    }
    const points = Array.from(routes[0]?.getElementsByTagNameNS('*', 'rtept')
        ?? tracks[0]?.getElementsByTagNameNS('*', 'trkpt')
        ?? xml.getElementsByTagNameNS('*', 'wpt'));
    if (points.length < 2 || points.length > maxWaypoints) {
        throw new Error(`Use a GPX with 2–${maxWaypoints} waypoints. Export dense tracks as a simplified route first.`);
    }
    return points.map((point, index) => {
        const waypoint = {
            name: point.getElementsByTagNameNS('*', 'name')[0]?.textContent?.trim() || `Waypoint ${index + 1}`,
            lat: Number(point.getAttribute('lat') ?? NaN),
            lon: Number(point.getAttribute('lon') ?? NaN),
        };
        if (!validPoint(waypoint)) throw new Error(`Invalid coordinate at waypoint ${index + 1}.`);
        return waypoint;
    });
}
