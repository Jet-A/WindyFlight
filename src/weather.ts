import type { Station } from './route';

const levels = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500];
const profileFields = ['geopotential_height', 'cloud_cover', 'temperature', 'wind_speed', 'wind_direction'];
const surfaceFields = ['visibility', 'weather_code', 'is_day', 'precipitation', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'freezing_level_height'];
const fields = [...surfaceFields, ...levels.flatMap(level => profileFields.map(field => `${field}_${level}hPa`))];
const hour = 3_600_000;
const feetPerMeter = 3.28084;
const maxProfileGap = 4500;

interface Forecast {
    elevation: number | null;
    hourly: Record<string, (number | null)[]> & { time: number[] };
}

export interface Layer {
    altitude: number;
    cloud: number | null;
    temperature: number | null;
    headwind: number | null;
}

export interface Limits {
    terrainBuffer: number;
    visibility: number;
}

export interface Cell {
    cloud: number | null;
    temperature: number | null;
    headwind: number | null;
    issue: string;
}

export interface Column extends Station {
    eta: number;
    terrain: number | null;
    visibility: number | null;
    lowCloud: number | null;
    midCloud: number | null;
    highCloud: number | null;
    base: number | null;
    ceilingProxy: number | null;
    flags: string[];
    profile: Layer[];
    freezingLevel: number | null;
    freezingEstimated: boolean;
    cells: Cell[];
}

function hourParam(time: number) {
    return new Date(time).toISOString().slice(0, 16);
}

export async function fetchForecasts(stations: Station[], departure: number, arrival: number, signal: AbortSignal) {
    const key = ({ lat, lon }: Station) => `${lat.toFixed(4)},${lon.toFixed(4)}`;
    const unique = [...new Map(stations.map(station => [key(station), station])).values()];
    const byPoint = new Map<string, Forecast>();
    for (let offset = 0; offset < unique.length; offset += 12) {
        const batch = unique.slice(offset, offset + 12);
        const query = new URLSearchParams({
            latitude: batch.map(station => station.lat.toFixed(4)).join(','),
            longitude: batch.map(station => station.lon.toFixed(4)).join(','),
            hourly: fields.join(','),
            start_hour: hourParam(Math.floor(departure / hour) * hour),
            end_hour: hourParam(Math.ceil(arrival / hour) * hour),
            timezone: 'GMT',
            timeformat: 'unixtime',
            wind_speed_unit: 'kn',
            cell_selection: 'nearest',
        });
        const response = await fetch(`https://api.open-meteo.com/v1/forecast?${query}`, { signal });
        if (!response.ok) {
            throw new Error(response.status === 429
                ? 'The forecast service is rate-limited. Wait a minute and retry.'
                : `The forecast service returned HTTP ${response.status}. Check the requested times and retry.`);
        }
        const data = await response.json() as Forecast | Forecast[];
        const profiles = Array.isArray(data) ? data : [data];
        if (profiles.length !== batch.length || profiles.some(profile => !Array.isArray(profile.hourly?.time))) {
            throw new Error('The forecast service returned incomplete route data.');
        }
        batch.forEach((station, index) => byPoint.set(key(station), profiles[index]));
    }
    return stations.map(station => byPoint.get(key(station))!);
}

function value(forecast: Forecast, name: string, index: number) {
    const result = forecast.hourly[name]?.[index];
    return typeof result === 'number' && Number.isFinite(result) ? result : null;
}

function layersAt(forecast: Forecast, index: number, terrain: number, course: number): Layer[] {
    return levels.flatMap(level => {
        const height = value(forecast, `geopotential_height_${level}hPa`, index);
        if (height === null || height * feetPerMeter < terrain) return [];
        const speed = value(forecast, `wind_speed_${level}hPa`, index);
        const direction = value(forecast, `wind_direction_${level}hPa`, index);
        return [{
            altitude: height * feetPerMeter,
            cloud: value(forecast, `cloud_cover_${level}hPa`, index),
            temperature: value(forecast, `temperature_${level}hPa`, index),
            headwind: speed === null || direction === null ? null : speed * Math.cos((direction - course) * Math.PI / 180),
        }];
    }).sort((a, b) => a.altitude - b.altitude);
}

export function interpolateProfile(layers: Layer[], altitude: number) {
    const lower = layers.filter(layer => layer.altitude <= altitude).at(-1);
    const upper = layers.find(layer => layer.altitude >= altitude);
    if (!lower || !upper || upper.altitude - lower.altitude > maxProfileGap) {
        return { cloud: null, temperature: null, headwind: null };
    }
    const fraction = upper === lower ? 0 : (altitude - lower.altitude) / (upper.altitude - lower.altitude);
    const interpolate = (field: 'cloud' | 'temperature' | 'headwind') => {
        const from = lower[field];
        const to = upper[field];
        return from === null || to === null ? null : from + fraction * (to - from);
    };
    return { cloud: interpolate('cloud'), temperature: interpolate('temperature'), headwind: interpolate('headwind') };
}

export function freezingAltitude(layers: Layer[]) {
    for (let index = 0; index < layers.length; index++) {
        const lower = layers[index];
        const upper = layers[index + 1];
        if (lower.temperature === 0) return lower.altitude;
        if (!upper || lower.temperature === null || upper.temperature === null
            || upper.altitude - lower.altitude > maxProfileGap) continue;
        if (lower.temperature * upper.temperature < 0) {
            return lower.altitude + (upper.altitude - lower.altitude) * lower.temperature
                / (lower.temperature - upper.temperature);
        }
    }
    return null;
}

function estimate(layers: Layer[], altitude: number): Cell {
    const { cloud, temperature, headwind } = interpolateProfile(layers, altitude);
    if (cloud === null || temperature === null || headwind === null) {
        return { cloud, temperature, headwind, issue: 'Missing vertical data' };
    }
    let issue = '';
    if (temperature <= 2 && cloud >= 20) issue = 'Cold and cloudy';
    else if (cloud >= 35 || layers.some(layer => Math.abs(layer.altitude - altitude) < 1000 && (layer.cloud ?? 0) >= 50)) {
        issue = 'Modeled cloud nearby';
    }
    return { cloud, temperature, headwind, issue };
}

export function buildColumns(stations: Station[], forecasts: Forecast[], departure: number, speed: number,
    altitudes: number[], limits: Limits): Column[] {
    return stations.map((station, index) => {
        const eta = departure + station.nm / speed * hour;
        const forecast = forecasts[index];
        const terrain = typeof forecast.elevation === 'number' && Number.isFinite(forecast.elevation)
            ? forecast.elevation * feetPerMeter : null;
        const firstHour = Math.floor(eta / hour) * 3600;
        const lastHour = Math.ceil(eta / hour) * 3600;
        const indexes = firstHour === lastHour ? [firstHour] : [firstHour, lastHour];
        const times = indexes.map(time => forecast.hourly.time.indexOf(time));
        const nearest = Math.abs(firstHour * 1000 - eta) <= Math.abs(lastHour * 1000 - eta) ? 0 : times.length - 1;
        const surface = (field: string) => times.map(time => value(forecast, field, time));
        const visibilityValues = surface('visibility');
        const visibility = visibilityValues.every(item => item !== null) ? Math.min(...visibilityValues) / 1609.344 : null;
        const lowCloud = value(forecast, 'cloud_cover_low', times[nearest]);
        const weather = surface('weather_code');
        const daylight = surface('is_day');
        const precipitation = surface('precipitation');
        const flags: string[] = [];
        if (terrain === null || visibility === null || weather.includes(null) || daylight.includes(null)
            || precipitation.includes(null)) flags.push('Missing surface data');
        if (visibility !== null && visibility < limits.visibility) flags.push('Low modeled visibility');
        if (daylight.includes(0)) flags.push('Night in forecast window');
        if (weather.some(code => code !== null && code >= 95)) flags.push('Thunderstorm signal');
        if (weather.some(code => code !== null && [56, 57, 65, 66, 67, 75, 82, 86].includes(code))) {
            flags.push('Heavy or freezing precipitation signal');
        }
        if (weather.includes(45) || weather.includes(48)) flags.push('Fog signal');
        const layers = terrain === null ? [] : times.map(time => layersAt(forecast, time, terrain, station.course));
        const profile = layers[nearest] ?? [];
        const midCloud = value(forecast, 'cloud_cover_mid', times[nearest]);
        const highCloud = value(forecast, 'cloud_cover_high', times[nearest]);
        // First qualifying model levels, never used as observed ceilings or in scoring.
        const base = profile.find(layer => (layer.cloud ?? 0) >= 15)?.altitude ?? null;
        const ceilingProxy = profile.find(layer => (layer.cloud ?? 0) >= 62.5)?.altitude ?? null;
        const modeledFreezing = value(forecast, 'freezing_level_height', times[nearest]);
        const freezingLevel = modeledFreezing === null ? freezingAltitude(profile) : modeledFreezing * feetPerMeter;
        const ridge = Math.max(...(station.terrainAhead ?? []).map(point => point.terrain ?? -Infinity));
        const cells = altitudes.map(altitude => {
            if (terrain !== null && altitude <= terrain) {
                return { cloud: null, temperature: null, headwind: null, issue: 'At or below sampled terrain' };
            }
            const estimates = layers.map(profile => estimate(profile, altitude));
            const display = estimates[nearest] ?? { cloud: null, temperature: null, headwind: null, issue: 'Missing vertical data' };
            let issue = display.issue;
            if (estimates.some(cell => cell.issue === 'Missing vertical data')) issue = 'Missing vertical data';
            else if (!issue) issue = estimates.find(cell => cell.issue)?.issue ?? '';
            if (!issue && terrain !== null && altitude - terrain < limits.terrainBuffer) issue = 'Below sampled terrain buffer';
            if (!issue && altitude - ridge < limits.terrainBuffer) issue = 'Terrain buffer exceeded before next sample';
            return { ...display, issue };
        });
        return { ...station, eta, terrain, visibility, lowCloud, midCloud, highCloud, base, ceilingProxy, flags, profile, freezingLevel,
            freezingEstimated: modeledFreezing === null && freezingLevel !== null, cells };
    });
}

export function rankedAltitudes(columns: Column[], altitudes: number[]) {
    if (!columns.length || columns.some(column => column.flags.length)) return [];
    return altitudes.flatMap((altitude, index) => {
        const cells = columns.map(column => column.cells[index]);
        if (cells.some(cell => cell.issue || cell.headwind === null || cell.cloud === null)) return [];
        const worstCloud = Math.max(...cells.map(cell => cell.cloud!));
        let headwind = 0;
        for (let index = 1; index < columns.length; index++) {
            headwind += (cells[index - 1].headwind! + cells[index].headwind!) / 2 * (columns[index].nm - columns[index - 1].nm);
        }
        headwind /= columns[columns.length - 1].nm - columns[0].nm;
        return [{ altitude, headwind, worstCloud }];
    }).sort((a, b) => a.worstCloud - b.worstCloud || a.headwind - b.headwind || a.altitude - b.altitude);
}
