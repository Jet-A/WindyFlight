import { offsetStation } from './route';
import { buildColumns, fetchForecasts, type Column, type Limits } from './weather';
import { type CloudMarker, paintProfile, plotBounds, type WeatherView } from './crossSection';

const lanes = (offset: number) => [`${offset} NM left`, 'Route', `${offset} NM right`];
export type Corridor = [Column[], Column[], Column[]];
const cache = new WeakMap<Column[], Map<number, Corridor>>();

export async function loadCorridor(center: Column[], speed: number, limits: Limits, distance: number, signal: AbortSignal): Promise<Corridor> {
    const previous = cache.get(center)?.get(distance);
    if (previous) return previous;
    const points = [-distance, distance].flatMap(offset => center.map(column => offsetStation(column, offset)));
    const start = center[0].eta;
    const forecasts = await fetchForecasts(points, start, center[center.length - 1].eta, signal);
    const sides = buildColumns(points, forecasts, start, speed, [], limits);
    const result: Corridor = [sides.slice(0, center.length), center, sides.slice(center.length)];
    const entries = cache.get(center) ?? new Map<number, Corridor>();
    entries.set(distance, result);
    cache.set(center, entries);
    return result;
}

// Paint each weather plane once per data or scale change, independent of the camera and cursor.
export function weatherPlanes(data: Corridor, width: number, height: number, view: WeatherView,
    ceiling: number, showFreezing: boolean, markers: CloudMarker[]) {
    const size = { width: Math.max(320, width), height: Math.max(320, height / 2) };
    const bounds = plotBounds(size.width, size.height);
    const images = data.map(columns => {
        const image = document.createElement('canvas');
        paintProfile(image, size.width, size.height, columns, view, null, ceiling, null, showFreezing, undefined, [], '', markers);
        return image;
    });
    return { images, bounds, size };
}

// Oblique projection of three vertical slices in along-track, cross-track and altitude coordinates.
// The route is straightened and the lateral and vertical axes exaggerated to separate the slices.
export function projection(width: number, height: number, angle: number, distance: number) {
    const radians = angle * Math.PI / 180;
    const scale = (height - 52) / (3 * Math.cos(radians) + 2 * Math.sin(radians));
    const shift = Math.min(width * 0.14, scale * Math.cos(radians));
    const gap = scale * Math.sin(radians);
    const rise = scale * Math.cos(radians);
    const run = Math.max(50, width - 106 - 2 * shift);
    const planes = lanes(distance).map((name, i) => ({
        name, x: 90 + (2 - i) * shift, y: 12 + i * (rise + gap),
    }));
    return { planes, run, rise };
}

export function paintCorridor(canvas: HTMLCanvasElement, width: number, height: number,
    textures: ReturnType<typeof weatherPlanes>, camera: ReturnType<typeof projection>,
    total: number, cursor: number, ceiling: number, probe: number | undefined) {
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(ratio, ratio);
    const { images, size, bounds } = textures;
    const { planes, run, rise } = camera;
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillStyle = '#112332';
    ctx.fillRect(0, 0, width, height);
    const ticks = width > 760 ? 8 : 3;
    for (let i = 0; i <= ticks; i++) {
        const x = i * run / ticks;
        ctx.beginPath();
        for (const p of planes) ctx.lineTo(p.x + x, p.y + rise);
        ctx.strokeStyle = '#466273';
        ctx.stroke();
        ctx.textAlign = i === ticks ? 'right' : 'center';
        ctx.fillStyle = '#c2d3e0';
        ctx.fillText(`${(total * i / ticks).toFixed(total < 10 ? 1 : 0)} NM`, planes[2].x + x, planes[2].y + rise + 20);
    }
    planes.forEach(({ name, x, y }, index) => {
        const image = images[index];
        const sx = image.width / size.width;
        const sy = image.height / size.height;
        ctx.drawImage(image, bounds.left * sx, bounds.top * sy, (bounds.right - bounds.left) * sx,
            (bounds.bottom - bounds.top) * sy, x, y, run, rise);
        ctx.textAlign = 'right';
        ctx.fillStyle = '#b8cdda';
        ctx.fillText(`${ceiling.toLocaleString()} ft`, x - 8, y + 5);
        ctx.fillText('0', x - 8, y + rise);
        ctx.fillStyle = index === 1 ? '#ffce56' : '#eef6ff';
        ctx.fillText(name, x - 8, y + rise / 2 + 4);
        ctx.strokeStyle = index === 1 ? '#ffce56' : '#86a5bd';
        ctx.strokeRect(x, y, run, rise);
        const at = x + run * cursor / total;
        ctx.fillStyle = '#112332';
        ctx.fillRect(at - 2, y, 4, rise);
        ctx.fillStyle = '#ffce56';
        ctx.fillRect(at - 1, y, 2, rise);
        if (probe != null && probe >= 0 && probe <= ceiling) {
            ctx.beginPath();
            ctx.arc(at, y + rise * (1 - probe / ceiling), 4, 0, 2 * Math.PI);
            ctx.fillStyle = '#112332';
            ctx.fill();
            ctx.strokeStyle = '#c2f8ff';
            ctx.stroke();
        }
    });
}
