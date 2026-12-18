import { airspaceKinds, displayLimit, type AirspaceSpan } from './airspace';
import { interpolateProfile, type Column } from './weather';
import { elevationAt, terrainProfile } from './terrain';
import type { TerrainSample } from './route';

export const weatherViews = {
    cloud: { name: 'Clouds', legend: ['0–14%', '15–34%', '35–69%', '70–100%'], colors: ['#173754', '#537591', '#9db6c8', '#edf5fa'] },
    temperature: { name: 'Temperature', legend: ['≤ −10°C', '−10 to 0°C', '0 to 10°C', '≥ 10°C'], colors: ['#476eae', '#7cb8d0', '#bca86a', '#dc9061'] },
    headwind: { name: 'Wind', legend: ['≥ 15 kt tailwind', 'Tailwind', 'Headwind', '≥ 15 kt headwind'], colors: ['#2a9b97', '#517c88', '#ad8063', '#dd7752'] },
};

export type WeatherView = keyof typeof weatherViews;
export const missingColor = '#233546';
export const terrainColor = '#584735';
export const flagColor = '#f3a365';
export const cloudMarkers = { base: '#58f1de', ceilingProxy: '#ff986a' };
export type CloudMarker = keyof typeof cloudMarkers;
export const freezingColor = '#eac2fa';
const accentColor = '#fae38e';
const textColor = '#c2d3e0';

export const utcTime = (value: number) => new Date(value).toISOString().slice(11, 16) + 'Z';

export function plotBounds(width: number, height: number) {
    return { left: 54, top: 39, right: width - 14, bottom: height - 60 };
}

export function stationAt(columns: Column[], fraction: number) {
    const distance = Math.max(0, Math.min(1, fraction)) * columns[columns.length - 1].nm;
    const index = columns.findIndex((column, index) => index === columns.length - 1
        || distance < (column.nm + columns[index + 1].nm) / 2);
    return index;
}

function bucket(value: number, view: WeatherView) {
    const breaks = view === 'cloud' ? [15, 35, 70] : view === 'temperature' ? [-10, 0, 10] : [-15, 0, 15];
    return breaks.filter(limit => value >= limit).length;
}

export function paintProfile(canvas: HTMLCanvasElement, width: number, height: number, columns: Column[], view: WeatherView,
    cursorNM: number | null, ceiling: number, comparison: number | null, showFreezing: boolean, probe: number | undefined,
    airspaces: AirspaceSpan[] = [], selectedAirspace = '', markers: CloudMarker[] = []) {
    if (width < 100 || height < 100 || !columns.length) return;
    const pixelRatio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(pixelRatio, pixelRatio);

    const { left, top, right, bottom } = plotBounds(width, height);
    const total = columns[columns.length - 1].nm;
    const x = (distance: number) => left + distance / total * (right - left);
    const y = (altitude: number) => bottom - Math.max(0, Math.min(ceiling, altitude)) / ceiling * (bottom - top);
    const colors = weatherViews[view].colors;
    const step = 250;
    ctx.fillStyle = '#112332';
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, right - left, bottom - top);
    ctx.clip();
    const texture = document.createElement('canvas');
    texture.width = texture.height = 7;
    const stripe = texture.getContext('2d');
    if (stripe) {
        stripe.fillStyle = missingColor;
        stripe.fillRect(0, 0, 7, 7);
        stripe.strokeStyle = '#41586b';
        stripe.beginPath();
        stripe.moveTo(0, 7);
        stripe.lineTo(7, 0);
        stripe.stroke();
    }
    ctx.fillStyle = ctx.createPattern(texture, 'repeat') ?? missingColor;
    ctx.fillRect(left, top, right - left, bottom - top);
    columns.forEach((column, index) => {
        const start = index ? x((columns[index - 1].nm + column.nm) / 2) : left;
        const end = index < columns.length - 1 ? x((column.nm + columns[index + 1].nm) / 2) : right;
        if (column.terrain !== null) {
            for (let altitude = 0; altitude < ceiling; altitude += step) {
                const value = interpolateProfile(column.profile, altitude + step / 2)[view];
                if (value === null) continue;
                ctx.fillStyle = colors[bucket(value, view)];
                if (altitude + step <= column.terrain) continue;
                const rowTop = Math.floor(y(altitude + step) * pixelRatio) / pixelRatio;
                const rowBottom = Math.ceil(y(Math.max(altitude, column.terrain)) * pixelRatio) / pixelRatio;
                ctx.fillRect(start, rowTop, end - start + 0.4, rowBottom - rowTop);
            }
        }
    });

    // Draw terrain only between pairs of samples with an available elevation.
    const terrain = terrainProfile(columns);
    terrain.slice(1).forEach((column, index) => {
        const previous = terrain[index];
        if (previous.terrain === null || column.terrain === null) return;
        const before = x(previous.nm);
        const after = x(column.nm);
        const previousY = y(previous.terrain);
        const currentY = y(column.terrain);
        ctx.fillStyle = terrainColor;
        ctx.beginPath();
        ctx.moveTo(before, bottom);
        ctx.lineTo(before, previousY);
        ctx.lineTo(after, currentY);
        ctx.lineTo(after, bottom);
        ctx.fill();
        line(ctx, before, previousY, after, currentY, '#d4a976');
    });

    for (const span of airspaces) {
        if (!span.exclusion) paintAirspace(ctx, span, terrain, x, y, ceiling, span.id === selectedAirspace);
    }

    const altitudeTick = ceiling <= 8000 ? 2000 : 3000;
    for (let altitude = 0; altitude <= ceiling; altitude += altitudeTick) {
        line(ctx, left, y(altitude), right, y(altitude), '#b0cada42');
    }
    ctx.setLineDash([4, 4]);
    const fixes = columns.filter((column, index) => column.waypoint && column.nm !== columns[index - 1]?.nm);
    fixes.forEach(fix => line(ctx, x(fix.nm), top, x(fix.nm), bottom, '#d8e6f57a'));
    if (comparison !== null && comparison <= ceiling) line(ctx, left, y(comparison), right, y(comparison), accentColor);
    ctx.setLineDash([]);
    if (showFreezing) {
        ctx.lineWidth = 2;
        const crossings = columns.map(column => column.freezingLevel !== null
            && (column.terrain === null || column.freezingLevel >= column.terrain) ? column.freezingLevel : null);
        columns.forEach((column, index) => {
            const altitude = crossings[index];
            if (altitude === null || altitude < 0 || altitude > ceiling) return;
            const at = x(column.nm);
            ctx.fillStyle = freezingColor;
            ctx.fillRect(at - 1.5, y(altitude) - 1.5, 3, 3);
            const previous = crossings[index - 1];
            if (index && previous !== null && previous >= 0 && previous <= ceiling) {
                ctx.setLineDash(column.freezingEstimated || columns[index - 1].freezingEstimated ? [3, 3] : []);
                line(ctx, x(columns[index - 1].nm), y(previous), at, y(altitude), freezingColor);
            }
        });
        ctx.setLineDash([]);
        ctx.lineWidth = 1;
    }
    for (const key of markers) {
        columns.forEach((column, index) => {
            const altitude = column[key];
            if (altitude === null || altitude > ceiling) return;
            const at = x(column.nm);
            const level = y(altitude);
            ctx.beginPath();
            if (key === 'base') ctx.arc(at, level, 5.5, 0, 2 * Math.PI);
            else ctx.rect(at - 2.5, level - 2.5, 5, 5);
            ctx.fillStyle = cloudMarkers[key];
            ctx.strokeStyle = '#112332';
            ctx.lineWidth = 1;
            ctx.fill();
            ctx.stroke();
        });
    }
    // The 3D renderer reuses the plot as a texture and draws its own projected cursor.
    if (cursorNM === null) {
        ctx.restore();
        return;
    }
    const cursor = x(cursorNM);
    ctx.lineWidth = 3;
    line(ctx, cursor, top, cursor, bottom, '#112332');
    ctx.lineWidth = 1.5;
    line(ctx, cursor, top, cursor, bottom, '#ffce56');
    const ground = elevationAt(terrain, cursorNM);
    if (ground !== null && ground <= ceiling) {
        ctx.beginPath();
        ctx.arc(cursor, y(ground), 4, 0, Math.PI * 2);
        ctx.fillStyle = '#ffce56';
        ctx.fill();
        ctx.strokeStyle = '#112332';
        ctx.stroke();
    }
    if (probe !== undefined && Number.isFinite(probe) && probe >= 0 && probe <= ceiling) {
        ctx.beginPath();
        ctx.arc(cursor, y(probe), 4, 0, Math.PI * 2);
        ctx.fillStyle = '#112332';
        ctx.fill();
        ctx.strokeStyle = '#c2f8ff';
        ctx.lineWidth = 2;
        ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = '#718b9d';
    ctx.strokeRect(left, top, right - left, bottom - top);
    ctx.font = `${width >= 800 ? 13 : 11}px system-ui, sans-serif`;
    ctx.fillStyle = textColor;
    ctx.textAlign = 'left';
    ctx.fillText('ft MSL', 8, top - 7);
    ctx.textAlign = 'right';
    for (let altitude = 0; altitude <= ceiling; altitude += altitudeTick) {
        ctx.fillText(altitude.toLocaleString(), left - 7, y(altitude) + 4);
    }
    columns.forEach((column, index) => {
        const start = index ? x((columns[index - 1].nm + column.nm) / 2) : left;
        const end = index < columns.length - 1 ? x((column.nm + columns[index + 1].nm) / 2) : right;
        ctx.fillStyle = column.flags.length ? flagColor : '#324957';
        ctx.fillRect(start, bottom + 2, end - start, 5);
    });
    ctx.fillStyle = textColor;
    const divisions = width < 400 ? 2 : width < 800 ? 4 : 8;
    for (let index = 0; index <= divisions; index++) {
        const fraction = index / divisions;
        const at = x(total * fraction);
        ctx.textAlign = index === 0 ? 'left' : index === divisions ? 'right' : 'center';
        ctx.fillText(`${(total * fraction).toFixed(total < 10 ? 1 : 0)} NM`, at, bottom + 25);
        const eta = columns[0].eta + fraction * (columns[columns.length - 1].eta - columns[0].eta);
        ctx.fillText(utcTime(eta), at, bottom + 42);
    }
    ctx.textAlign = 'center';
    const laneEnds = [-Infinity, -Infinity];
    fixes.forEach((fix, index) => {
        const at = Math.max(left + 8, Math.min(right - 8, x(fix.nm)));
        const lane = laneEnds.findIndex(last => at - last >= 18);
        if (lane === -1) return;
        const labelY = 13 + lane * 15;
        line(ctx, at, labelY + 3, x(fix.nm), top, '#718b9d');
        ctx.fillStyle = '#d5e8f2';
        ctx.fillText(String(index + 1), at, labelY);
        laneEnds[lane] = at;
    });
}

function paintAirspace(ctx: CanvasRenderingContext2D, span: AirspaceSpan, columns: TerrainSample[],
    x: (distance: number) => number, y: (altitude: number) => number, ceiling: number, selected: boolean) {
    const color = airspaceKinds[span.kind].color;
    const stops = [span.entry, ...columns.filter(column => column.nm > span.entry && column.nm < span.exit)
        .map(column => column.nm), span.exit];
    const shape = [...new Set(stops)].map(nm => {
        const terrain = elevationAt(columns, nm);
        const lower = displayLimit(span.floor, terrain);
        const upper = displayLimit(span.ceiling, terrain);
        if (lower === null || upper === null) return null;
        return { distance: nm, bottom: Math.max(lower, terrain ?? 0), top: upper };
    });
    ctx.save();
    ctx.lineWidth = selected ? 2 : 1;
    ctx.strokeStyle = color;
    ctx.fillStyle = color + (selected ? '4a' : '20');
    if (span.floor.reference === 'flight' || span.ceiling.reference === 'flight') ctx.setLineDash([4, 3]);
    let start = 0;
    while (start < shape.length) {
        const nextGap = shape.findIndex((point, index) => index >= start && point === null);
        const end = nextGap < 0 ? shape.length : nextGap;
        const points = shape.slice(start, end).filter(point => point !== null);
        start = end + 1;
        if (points.length < 2 || points.every(point => point.bottom >= ceiling || point.top <= point.bottom)) continue;
        ctx.beginPath();
        ctx.moveTo(x(points[0].distance), y(points[0].bottom));
        points.forEach(point => ctx.lineTo(x(point.distance), y(point.bottom)));
        for (let index = points.length - 1; index >= 0; index--) {
            const point = points[index];
            ctx.lineTo(x(point.distance), y(Math.max(point.top, point.bottom)));
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        const first = points[0];
        const last = points[points.length - 1];
        const middle = points[Math.floor(points.length / 2)];
        if (x(last.distance) - x(first.distance) > 34 && y(middle.bottom) - y(middle.top) > 24) {
            ctx.save();
            ctx.setLineDash([]);
            ctx.font = 'bold 11px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.lineWidth = 3;
            ctx.strokeStyle = '#112332';
            ctx.fillStyle = color;
            const label = ['B', 'C', 'D'].includes(span.kind) ? `Class ${span.kind}` : span.kind;
            const labelX = (x(first.distance) + x(last.distance)) / 2;
            const labelY = (y(middle.bottom) + y(middle.top)) / 2 + 4;
            ctx.strokeText(label, labelX, labelY);
            ctx.fillText(label, labelX, labelY);
            ctx.restore();
        }
    }
    ctx.restore();
}

function line(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
}
