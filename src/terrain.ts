import { routePosition, type Station, type TerrainSample } from './route';

// Keep the extra DEM requests bounded even for long routes. Each weather station
// owns the interior samples up to the next one, so they can be reused across ETAs.
export async function loadTerrain(stations: Station[], reversed: Station[] | undefined, signal: AbortSignal) {
    const total = stations[stations.length - 1].nm;
    const spacing = Math.max(1, total / 540);
    const points = stations.flatMap((station, index) => {
        const next = stations[index + 1];
        if (!next) return [];
        const steps = Math.ceil((next.nm - station.nm) / spacing);
        return Array.from({ length: Math.max(0, steps - 1) }, (_, step) => {
            const nm = station.nm + (step + 1) * (next.nm - station.nm) / steps;
            return { ...routePosition(stations, nm), index, nm };
        });
    });
    const request = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
    const samples: TerrainSample[][] = stations.map(() => []);
    try {
        for (let index = 0; index < points.length; index += 80) {
            const batch = points.slice(index, index + 80);
            const params = new URLSearchParams({
                latitude: batch.map(point => point.lat.toFixed(5)).join(','),
                longitude: batch.map(point => point.lon.toFixed(5)).join(','),
            });
            const response = await fetch(`https://api.open-meteo.com/v1/elevation?${params}`, { signal: request });
            if (!response.ok) return;
            const { elevation } = await response.json();
            if (!Array.isArray(elevation) || elevation.length !== batch.length || !elevation.every(Number.isFinite)) return;
            batch.forEach((point, item) => {
                samples[point.index].push({ nm: point.nm, terrain: elevation[item] * 3.28084 });
            });
        }
    } catch {
        // The forecast stations still supply the original coarse terrain profile.
        return;
    }
    stations.forEach((station, index) => {
        station.terrainAhead = samples[index];
    });
    if (reversed) {
        const last = reversed[reversed.length - 1].nm;
        const ordered = samples.flat().reverse().map(point => ({ ...point, nm: last - point.nm }));
        reversed.forEach((station, index) => {
            const next = reversed[index + 1];
            station.terrainAhead = next ? ordered.filter(point => point.nm > station.nm && point.nm < next.nm) : [];
        });
    }
}

export function terrainProfile(columns: (Station & TerrainSample)[]): TerrainSample[] {
    return columns.flatMap(column => [{ nm: column.nm, terrain: column.terrain }, ...column.terrainAhead ?? []]);
}

export function elevationAt(points: TerrainSample[], nm: number) {
    const index = points.findIndex(point => point.nm >= nm);
    if (index < 0) return points.at(-1)?.terrain ?? null;
    const to = points[index];
    if (!index || to.nm === nm) return to.terrain;
    const from = points[index - 1];
    if (from.terrain === null || to.terrain === null) return null;
    return from.terrain + (to.terrain - from.terrain) * (nm - from.nm) / (to.nm - from.nm);
}
